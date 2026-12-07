import { useCallback, useEffect, useRef, useState } from 'react'
import { ActiveMemoryBar, type RunningSnapshot } from './components/ActiveMemoryBar'
import { ConfirmDialog } from './components/ConfirmDialog'
import { HeaderStatus } from './components/HeaderStatus'
import { ModelTable } from './components/ModelTable'
import { ModelTunerDrawer, type TunerTarget } from './components/ModelTunerDrawer'
import { PullModelModal } from './components/PullModelModal'
import { useToast } from './components/Toasts'
import { errorMessage } from './components/ui'
import { api, type Health, type LocalModel, type Models } from './lib/api'
import { formatBytes } from './lib/format'
import { usePolling } from './lib/usePolling'
import { usePull } from './lib/usePull'

const POLL_MS = 4000
const HIGHLIGHT_MS = 4000
/** Ollama answers an unload before the memory is free: look again after this. */
const UNLOAD_RECHECK_MS = 1500

export default function App() {
  const notify = useToast()

  const [health, setHealth] = useState<Health | null>(null)
  const [serverReachable, setServerReachable] = useState(true)
  const [running, setRunning] = useState<RunningSnapshot | null>(null)
  const [models, setModels] = useState<Models | null>(null)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [unloading, setUnloading] = useState<ReadonlySet<string>>(() => new Set())
  const [highlight, setHighlight] = useState<string | null>(null)

  const [tuner, setTuner] = useState<TunerTarget | null>(null)
  const [tunerOpen, setTunerOpen] = useState(false)
  const tunerSaved = useRef(false)

  const [deleting, setDeleting] = useState<LocalModel | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const [pullOpen, setPullOpen] = useState(false)
  const pullOpenRef = useRef(pullOpen)
  useEffect(() => {
    pullOpenRef.current = pullOpen
  }, [pullOpen])

  // Requests can finish out of order (a poll, a refresh, the reload after an
  // unload): only the most recently started one may update the screen.
  const modelsRound = useRef(0)
  const liveRound = useRef(0)
  const wasConnected = useRef<boolean | null>(null)

  // Unloading or deleting removes the button that has focus, a render or two
  // later. When that happens, focus goes to the section's heading instead of
  // falling back to the start of the page.
  const pendingFocus = useRef<{ id: string; until: number } | null>(null)
  const focusWhenLost = (id: string) => {
    pendingFocus.current = { id, until: Date.now() + 10_000 }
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
      const data = await api.models()
      if (round !== modelsRound.current) return
      setModels(data)
      setModelsError(null)
    } catch (error) {
      if (round === modelsRound.current) setModelsError(errorMessage(error))
    }
  }, [])

  /** Checks the connection and what is in memory; resolves to whether Ollama answered. */
  const loadLive = useCallback(async (): Promise<boolean> => {
    const round = ++liveRound.current
    const firstRound = wasConnected.current === null
    let current: Health
    try {
      current = await api.health()
    } catch (error) {
      if (round !== liveRound.current) return false
      setServerReachable(false)
      setRunning(null)
      setUnloading(new Set())
      // Without a list yet, the table says why.
      setModelsError(errorMessage(error))
      wasConnected.current = false
      return false
    }
    if (round !== liveRound.current) return current.connected
    setServerReachable(true)
    setHealth(current)
    const reconnected = current.connected && wasConnected.current === false
    wasConnected.current = current.connected
    if (!current.connected) {
      setRunning(null)
      setUnloading(new Set())
      setModelsError(current.error ?? 'Ollama does not answer.')
      return false
    }
    if (firstRound || reconnected) void loadModels()
    try {
      const data = await api.running()
      if (round !== liveRound.current) return true
      setRunning({ data, receivedAt: Date.now() })
      // A model stays "unloading" until Ollama stops listing it.
      setUnloading((all) => {
        if (all.size === 0) return all
        const listed = new Set(data.models.map((model) => model.name))
        const next = new Set([...all].filter((name) => listed.has(name)))
        return next.size === all.size ? all : next
      })
    } catch {
      // Ollama went away between the two requests; the next round shows it.
    }
    return true
  }, [loadModels])

  const poll = useCallback(async () => {
    await loadLive()
  }, [loadLive])
  usePolling(poll, POLL_MS)

  useEffect(() => {
    if (!highlight) return
    const timer = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS)
    return () => window.clearTimeout(timer)
  }, [highlight])

  const refresh = async () => {
    setRefreshing(true)
    try {
      if (await loadLive()) await loadModels()
    } finally {
      setRefreshing(false)
    }
  }

  const loaded = new Set(running?.data.models.map((model) => model.name))

  const unload = async (name: string) => {
    setUnloading((all) => new Set(all).add(name))
    try {
      await api.unload(name)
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
      keepEdits && previous?.model.name === model.name
        ? previous
        : { model, session: (previous?.session ?? 0) + 1 },
    )
    setTunerOpen(true)
  }

  const saved = (name: string) => {
    tunerSaved.current = true
    setTunerOpen(false)
    notify('success', `Saved ${name}`)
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
      if (loaded.has(name)) await api.unload(name).catch(() => undefined)
      await api.remove(name)
      setDeleteOpen(false)
      notify('success', `Deleted ${name}`)
      focusWhenLost('models-title')
      await Promise.all([loadModels(), loadLive()])
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleteBusy(false)
    }
  }

  const { state: pull, start: startPull, cancel: cancelPull, reset: resetPull } = usePull({
    onSuccess: (model) => {
      setHighlight(model)
      void loadModels()
      if (!pullOpenRef.current) notify('success', `Pulled ${model}`)
    },
    onError: (model, message) => {
      if (!pullOpenRef.current) notify('error', `Couldn’t pull ${model}: ${message}`)
    },
  })

  const openPull = () => {
    // A result the person already saw (or heard about in a notification) gives way to the form.
    if (pull.phase !== 'running') resetPull()
    setPullOpen(true)
  }

  const connected = serverReachable ? (health ? health.connected : null) : false

  return (
    <>
      <HeaderStatus
        health={health}
        serverReachable={serverReachable}
        refreshing={refreshing}
        onRefresh={refresh}
        pull={pull}
        showPull={!pullOpen}
        onShowPull={() => setPullOpen(true)}
      />

      <main className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
        <ActiveMemoryBar running={running} connected={connected} unloading={unloading} onUnload={unload} />
        <ModelTable
          models={models?.models ?? null}
          totalSize={models?.total_size ?? 0}
          error={modelsError}
          loaded={loaded}
          highlight={highlight}
          onConfigure={configure}
          onDelete={askDelete}
          onPull={openPull}
          onRetry={refresh}
        />
      </main>

      <footer className="mx-auto flex max-w-7xl flex-wrap gap-x-5 gap-y-1 px-4 pb-8 text-xs text-hay-dim sm:px-6">
        <span>LlamaBarn {health?.app_version}</span>
        <a href="/api/docs" className="underline decoration-rail-strong underline-offset-4 hover:text-hay">
          API reference
        </a>
      </footer>

      <ModelTunerDrawer
        target={tuner}
        open={tunerOpen}
        existing={models?.models ?? []}
        onClose={() => setTunerOpen(false)}
        onSaved={saved}
      />

      <PullModelModal
        open={pullOpen}
        onClose={() => setPullOpen(false)}
        pull={pull}
        onStart={startPull}
        onCancel={cancelPull}
        onReset={resetPull}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={
          <>
            Delete <span className="font-mono [overflow-wrap:anywhere]">{deleting?.name}</span>?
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
            This removes it from the Ollama server and frees up to{' '}
            <span className="font-mono text-ink">{formatBytes(deleting.size)}</span> of disk; parts it shares with
            other models stay.
            {loaded.has(deleting.name) && ' It is unloaded from memory first.'} Pulling it again downloads it anew.
          </p>
        )}
      </ConfirmDialog>
    </>
  )
}
