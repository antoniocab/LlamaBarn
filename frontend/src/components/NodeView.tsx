import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { ApiError, api, type Connection, type LocalModel, type Models, type NodeStatus } from '../lib/api'
import { chatLink } from '../lib/connections'
import { formatBytes } from '../lib/format'
import { usePolling } from '../lib/usePolling'
import type { WakeState } from '../lib/useWake'
import { ActiveMemoryBar, type RunningSnapshot } from './ActiveMemoryBar'
import { ConfirmDialog } from './ConfirmDialog'
import { ModelTable } from './ModelTable'
import { ModelTunerDrawer, type TunerTarget } from './ModelTunerDrawer'
import { NodeOffline } from './NodeOffline'
import { useToast } from './Toasts'
import { errorMessage } from './ui'

const POLL_MS = 4000
const HIGHLIGHT_MS = 4000
/** Ollama answers an unload before the memory is free: look again after this. */
const UNLOAD_RECHECK_MS = 1500

export interface NodeViewHandle {
  /** Load the models and what is in memory again. */
  refresh: () => Promise<void>
  /** A download to `connectionId` finished: show the new model if it is this server. */
  pulled: (connectionId: string, model: string) => void
}

interface NodeViewProps {
  ref?: Ref<NodeViewHandle>
  connection: Connection
  /** undefined until the first check of the server answers */
  status: NodeStatus | undefined
  wake: WakeState | undefined
  onPull: () => void
  onWake: () => void
  onStopWaking: () => void
  /** Check this server again now. */
  onRecheck: () => Promise<void>
  /** A request found the server gone: check it, so that it shows as offline. */
  onUnreachable: () => void
  onEdit: () => void
}

/** Memory and models of one server, or why it can't show them. Mounted afresh for each server. */
export function NodeView({
  ref,
  connection,
  status,
  wake,
  onPull,
  onWake,
  onStopWaking,
  onRecheck,
  onUnreachable,
  onEdit,
}: NodeViewProps) {
  const notify = useToast()
  const { id } = connection
  const online = status?.online === true

  const [running, setRunning] = useState<RunningSnapshot | null>(null)
  const [models, setModels] = useState<Models | null>(null)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [unloading, setUnloading] = useState<ReadonlySet<string>>(() => new Set())
  const [highlight, setHighlight] = useState<string | null>(null)

  const [tuner, setTuner] = useState<TunerTarget | null>(null)
  const [tunerOpen, setTunerOpen] = useState(false)
  const tunerSaved = useRef(false)

  const [deleting, setDeleting] = useState<LocalModel | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const onlineNow = useRef(online)
  const lost = useRef(onUnreachable)
  useEffect(() => {
    onlineNow.current = online
    lost.current = onUnreachable
  })

  // Requests can finish out of order (a poll, a refresh, the reload after an
  // unload): only the most recently started one may update the screen.
  const modelsRound = useRef(0)
  const liveRound = useRef(0)

  // Unloading or deleting removes the button that has focus, a render or two
  // later. When that happens, focus goes to the section's heading instead of
  // falling back to the start of the page.
  const pendingFocus = useRef<{ id: string; until: number } | null>(null)
  const focusWhenLost = (target: string) => {
    pendingFocus.current = { id: target, until: Date.now() + 10_000 }
    // A click elsewhere means the person chose where focus goes.
    document.addEventListener('pointerdown', () => (pendingFocus.current = null), { once: true, capture: true })
  }
  useEffect(() => {
    const pending = pendingFocus.current
    if (!pending) return
    if (Date.now() > pending.until) {
      pendingFocus.current = null
      return
    }
    const active = document.activeElement
    if (active && active !== document.body) return
    document.getElementById(pending.id)?.focus()
    pendingFocus.current = null
  })

  const loadModels = useCallback(async () => {
    const round = ++modelsRound.current
    try {
      const data = await api.models(id)
      if (round !== modelsRound.current) return
      setModels(data)
      setModelsError(null)
    } catch (error) {
      if (round !== modelsRound.current) return
      setModelsError(errorMessage(error))
      if (error instanceof ApiError && error.unreachable) lost.current()
    }
  }, [id])

  const loadLive = useCallback(async () => {
    const round = ++liveRound.current
    try {
      const data = await api.running(id)
      if (round !== liveRound.current) return
      setRunning({ data, receivedAt: Date.now() })
      // A model stays "unloading" until Ollama stops listing it.
      setUnloading((all) => {
        if (all.size === 0) return all
        const listed = new Set(data.models.map((model) => model.name))
        const next = new Set([...all].filter((name) => listed.has(name)))
        return next.size === all.size ? all : next
      })
    } catch (error) {
      if (round === liveRound.current && error instanceof ApiError && error.unreachable) lost.current()
    }
  }, [id])

  // Load everything when the server answers: at first, and when it comes back.
  // Both loaders set state only once the answers arrive.
  useEffect(() => {
    if (!online) return
    // oxlint-disable-next-line react/set-state-in-effect
    void loadModels()
    void loadLive()
  }, [online, loadModels, loadLive])

  const poll = useCallback(async () => {
    if (onlineNow.current) await loadLive()
  }, [loadLive])
  usePolling(poll, POLL_MS)

  useEffect(() => {
    if (!highlight) return
    const timer = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS)
    return () => window.clearTimeout(timer)
  }, [highlight])

  const refresh = useCallback(async () => {
    if (!onlineNow.current) return
    await Promise.all([loadModels(), loadLive()])
  }, [loadModels, loadLive])

  useImperativeHandle(
    ref,
    () => ({
      refresh,
      pulled: (connectionId, model) => {
        if (connectionId !== id) return
        setHighlight(model)
        void loadModels()
      },
    }),
    [refresh, id, loadModels],
  )

  const loaded = new Set(running?.data.models.map((model) => model.name))

  const unload = async (name: string) => {
    setUnloading((all) => new Set(all).add(name))
    try {
      await api.unload(id, name)
    } catch (error) {
      setUnloading((all) => {
        const next = new Set(all)
        next.delete(name)
        return next
      })
      notify('error', `Couldn’t unload ${name}: ${errorMessage(error)}`)
      return
    }
    notify('success', `Unloaded ${name}`)
    focusWhenLost('memory-title')
    await loadLive()
    window.setTimeout(() => void loadLive(), UNLOAD_RECHECK_MS)
  }

  const configure = (model: LocalModel) => {
    // Reopening the model that was closed without saving keeps its edits:
    // the drawer also closes on Esc or a click outside.
    const keepEdits = !tunerSaved.current
    tunerSaved.current = false
    setTuner((previous) =>
      keepEdits && previous?.model.name === model.name ? previous : { model, session: (previous?.session ?? 0) + 1 },
    )
    setTunerOpen(true)
  }

  const saved = (name: string) => {
    tunerSaved.current = true
    setTunerOpen(false)
    const chat = chatLink(connection.chat_url, name)
    notify(
      'success',
      `Saved ${name} on ${connection.name}`,
      chat ? { label: 'Open in Chat', href: chat, description: `Open in Chat: ${name} (new tab)` } : null,
    )
    setHighlight(name)
    void loadModels()
  }

  const askDelete = (model: LocalModel) => {
    setDeleting(model)
    setDeleteError(null)
    setDeleteOpen(true)
  }

  const confirmDelete = async () => {
    if (!deleting || deleteBusy) return
    const { name } = deleting
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      // Like `ollama rm`: a model still in memory is unloaded first.
      if (loaded.has(name)) await api.unload(id, name).catch(() => undefined)
      await api.remove(id, name)
      setDeleteOpen(false)
      notify('success', `Deleted ${name} from ${connection.name}`)
      focusWhenLost('models-title')
      await Promise.all([loadModels(), loadLive()])
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <>
      {status && !status.online ? (
        <NodeOffline
          connection={connection}
          status={status}
          wake={wake}
          onRetry={onRecheck}
          onWake={onWake}
          onStopWaking={onStopWaking}
          onEdit={onEdit}
        />
      ) : (
        <>
          <ActiveMemoryBar running={online ? running : null} unloading={unloading} onUnload={unload} />
          <ModelTable
            models={online ? (models?.models ?? null) : null}
            totalSize={models?.total_size ?? 0}
            error={online ? modelsError : null}
            loaded={loaded}
            highlight={highlight}
            chatUrl={connection.chat_url}
            canPull={online}
            onConfigure={configure}
            onDelete={askDelete}
            onPull={onPull}
            onRetry={refresh}
          />
        </>
      )}

      <ModelTunerDrawer
        connection={connection}
        target={tuner}
        open={tunerOpen}
        existing={models?.models ?? []}
        onClose={() => setTunerOpen(false)}
        onSaved={saved}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={
          <>
            Delete <span className="font-mono [overflow-wrap:anywhere]">{deleting?.name}</span> from {connection.name}?
          </>
        }
        confirmLabel="Delete"
        busyLabel="Deleting…"
        busy={deleteBusy}
        error={deleteError}
        onConfirm={confirmDelete}
        onClose={() => setDeleteOpen(false)}
      >
        {deleting && (
          <p>
            This removes it from {connection.name} and frees up to{' '}
            <span className="font-mono text-ink">{formatBytes(deleting.size)}</span> of disk; parts it shares with
            other models stay.
            {loaded.has(deleting.name) && ' It is unloaded from memory first.'} Pulling it again downloads it anew.
          </p>
        )}
      </ConfirmDialog>
    </>
  )
}
