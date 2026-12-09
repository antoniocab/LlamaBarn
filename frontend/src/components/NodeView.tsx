import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import {
  ApiError,
  api,
  type Benchmark,
  type Connection,
  type KeepAlive,
  type LocalModel,
  type Models,
  type NodeStatus,
} from '../lib/api'
import { chatLink } from '../lib/connections'
import { errorText } from '../lib/errors'
import { sameModel } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { usePolling } from '../lib/usePolling'
import type { WakeState } from '../lib/useWake'
import { ActiveMemoryBar, type RunningSnapshot } from './ActiveMemoryBar'
import { BenchmarkDialog } from './BenchmarkDialog'
import { ConfirmDialog } from './ConfirmDialog'
import { DuplicateModelDialog, type DuplicateTarget } from './DuplicateModelDialog'
import { ModelTable } from './ModelTable'
import { ModelTunerDrawer, type TunerTarget } from './ModelTunerDrawer'
import { NodeOffline } from './NodeOffline'
import { useToast } from './Toasts'

const POLL_MS = 4000
/** The model list changes less often (another app pulls or deletes one): look again this often. */
export const MODELS_POLL_MS = 30_000
const HIGHLIGHT_MS = 4000
/** Ollama answers an unload before the memory is free: look again after this. */
const UNLOAD_RECHECK_MS = 1500

export interface NodeViewHandle {
  /** Load the models and what is in memory again. */
  refresh: () => Promise<void>
  /** A download to `connectionId` finished: show the new model if it is this server. */
  pulled: (connectionId: string, model: string) => void
}

/** Open the tuner on a model as soon as the list of models has it (from the command palette). */
export interface TunerRequest {
  connectionId: string
  model: string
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
  /** A model to open the tuner on; `onTunerRequestDone` says it was handled. */
  tunerRequest?: TunerRequest | null
  onTunerRequestDone?: () => void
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
  tunerRequest = null,
  onTunerRequestDone,
}: NodeViewProps) {
  const notify = useToast()
  const { t, rich, format } = useI18n()
  const { id } = connection
  const online = status?.online === true

  const [running, setRunning] = useState<RunningSnapshot | null>(null)
  const [models, setModels] = useState<Models | null>(null)
  const [modelsError, setModelsError] = useState<unknown>(null)
  const [unloading, setUnloading] = useState<ReadonlySet<string>>(() => new Set())
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set())
  const [pinning, setPinning] = useState<ReadonlySet<string>>(() => new Set())
  const [highlight, setHighlight] = useState<string | null>(null)

  const [benchmarks, setBenchmarks] = useState<readonly Benchmark[]>([])
  const [benchmarking, setBenchmarking] = useState<string | null>(null)
  const [benchmarkFailure, setBenchmarkFailure] = useState<{ model: string; error: unknown } | null>(null)
  const [benchmarkShown, setBenchmarkShown] = useState<string | null>(null)
  const [benchmarkOpen, setBenchmarkOpen] = useState(false)

  const [tuner, setTuner] = useState<TunerTarget | null>(null)
  const [tunerOpen, setTunerOpen] = useState(false)
  const tunerSaved = useRef(false)

  const [duplicating, setDuplicating] = useState<DuplicateTarget | null>(null)
  const [duplicateOpen, setDuplicateOpen] = useState(false)

  const [deleting, setDeleting] = useState<LocalModel | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<unknown>(null)

  const onlineNow = useRef(online)
  const lost = useRef(onUnreachable)
  // The model the benchmark dialog shows while it is open: a result for it
  // shows there, any other as a notification.
  const benchmarkInView = useRef<string | null>(null)
  useEffect(() => {
    onlineNow.current = online
    lost.current = onUnreachable
    benchmarkInView.current = benchmarkOpen ? benchmarkShown : null
  })

  // Requests can finish out of order (a poll, a refresh, the reload after an
  // unload): only the most recently started one may update the screen.
  const modelsRound = useRef(0)
  const liveRound = useRef(0)
  const benchmarksRound = useRef(0)
  // The background check of the model list skips a turn while a request for
  // it is under way, or when the list just arrived.
  const modelsPending = useRef(0)
  const modelsAt = useRef(0)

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
    modelsPending.current += 1
    try {
      const data = await api.models(id)
      modelsAt.current = Date.now()
      if (round !== modelsRound.current) return
      setModels(data)
      setModelsError(null)
    } catch (error) {
      if (round !== modelsRound.current) return
      setModelsError(error)
      if (error instanceof ApiError && error.unreachable) lost.current()
    } finally {
      modelsPending.current -= 1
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

  // Benchmarks are an extra: when they can't be read, the table goes without.
  const loadBenchmarks = useCallback(async () => {
    const round = ++benchmarksRound.current
    try {
      const data = await api.benchmarks(id)
      if (round === benchmarksRound.current) setBenchmarks(data.benchmarks)
    } catch {
      // Keep what is shown.
    }
  }, [id])

  // Load everything when the server answers: at first, and when it comes back.
  // The loaders set state only once the answers arrive.
  useEffect(() => {
    if (!online) return
    // oxlint-disable-next-line react/set-state-in-effect
    void loadModels()
    void loadLive()
    void loadBenchmarks()
  }, [online, loadModels, loadLive, loadBenchmarks])

  const poll = useCallback(async () => {
    if (onlineNow.current) await loadLive()
  }, [loadLive])
  usePolling(poll, POLL_MS)

  // Models pulled, created or deleted by other apps show up without a refresh.
  const pollModels = useCallback(async () => {
    if (!onlineNow.current || modelsPending.current > 0) return
    if (Date.now() - modelsAt.current < MODELS_POLL_MS / 2) return
    await loadModels()
  }, [loadModels])
  usePolling(pollModels, MODELS_POLL_MS)

  useEffect(() => {
    if (!highlight) return
    const timer = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS)
    return () => window.clearTimeout(timer)
  }, [highlight])

  // Checks after an unload that are still to come. They are cancelled when the
  // view goes, and none is set after that: an unload can finish later.
  const rechecks = useRef<Set<number> | null>(null)
  useEffect(() => {
    const pending = new Set<number>()
    rechecks.current = pending
    return () => {
      rechecks.current = null
      pending.forEach((timer) => window.clearTimeout(timer))
    }
  }, [])
  /** Ollama answers an unload before the memory is free: look at it again in a moment. */
  const recheckLive = () => {
    const pending = rechecks.current
    if (!pending) return
    const timer = window.setTimeout(() => {
      pending.delete(timer)
      void loadLive()
    }, UNLOAD_RECHECK_MS)
    pending.add(timer)
  }

  const refresh = useCallback(async () => {
    if (!onlineNow.current) return
    await Promise.all([loadModels(), loadLive(), loadBenchmarks()])
  }, [loadModels, loadLive, loadBenchmarks])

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
  /** The model in memory with this name, as Ollama compares names (Qwen3:8B is qwen3:8b). */
  const inMemory = (name: string) => running?.data.models.find((model) => sameModel(model.name, name))

  const without = (all: ReadonlySet<string>, name: string) => {
    const next = new Set(all)
    next.delete(name)
    return next
  }

  const unload = async (name: string) => {
    setUnloading((all) => new Set(all).add(name))
    try {
      await api.unload(id, name)
    } catch (error) {
      setUnloading((all) => without(all, name))
      notify('error', t('toast.unload_failed', { model: name, error: errorText(error, t) }))
      return
    }
    notify('success', t('toast.unloaded', { model: name }))
    focusWhenLost('memory-title')
    await loadLive()
    recheckLive()
  }

  const load = async (name: string, keepAlive: KeepAlive) => {
    setLoading((all) => new Set(all).add(name))
    try {
      await api.load(id, name, keepAlive)
      notify('success', t('toast.loaded', { model: name, server: connection.name }))
      // Once in memory, the model's Load button goes: focus moves to where the model now shows.
      focusWhenLost('memory-title')
      await loadLive()
    } catch (error) {
      notify('error', t('toast.load_failed', { model: name, server: connection.name, error: errorText(error, t) }))
    } finally {
      setLoading((all) => without(all, name))
    }
  }

  /** keep_alive -1: the model stays in memory until it is unloaded. */
  const pin = async (name: string) => {
    setPinning((all) => new Set(all).add(name))
    try {
      await api.load(id, name, -1)
      notify('success', t('toast.pinned', { model: name }))
      // The button gives way to the Pinned badge.
      focusWhenLost('memory-title')
      await loadLive()
    } catch (error) {
      notify('error', t('toast.pin_failed', { model: name, error: errorText(error, t) }))
    } finally {
      setPinning((all) => without(all, name))
    }
  }

  const showBenchmark = (name: string) => {
    setBenchmarkShown(name)
    setBenchmarkOpen(true)
  }

  const benchmarkRunning = useRef(false)
  const benchmark = async (name: string) => {
    // One at a time: two models measured together would slow each other down.
    if (benchmarkRunning.current) return
    benchmarkRunning.current = true
    setBenchmarking(name)
    setBenchmarkFailure(null)
    showBenchmark(name)
    try {
      const result = await api.benchmark(id, name)
      // Newer than any list on its way.
      benchmarksRound.current += 1
      setBenchmarks((all) => [...all.filter((other) => !sameModel(other.model, result.model)), result])
      if (benchmarkInView.current !== name) {
        notify(
          'success',
          t('toast.benchmarked', {
            model: name,
            server: connection.name,
            speed: format.tokensPerSecond(result.gen_tok_s),
          }),
        )
      }
    } catch (error) {
      setBenchmarkFailure({ model: name, error })
      if (benchmarkInView.current !== name) {
        notify(
          'error',
          t('toast.benchmark_failed', { model: name, server: connection.name, error: errorText(error, t) }),
        )
      }
    } finally {
      benchmarkRunning.current = false
      setBenchmarking(null)
    }
    // The model is in memory now.
    void loadLive()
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

  // Asked from the command palette: once the list of models has the model.
  const handledRequest = useRef<TunerRequest | null>(null)
  useEffect(() => {
    const request = tunerRequest
    if (!request || request === handledRequest.current || request.connectionId !== id) return
    const list = models?.models
    // Wait for the list, unless it can't come: the server is offline, or the list couldn't be read.
    const unavailable = (status !== undefined && !status.online) || modelsError !== null
    if (!list && !unavailable) return
    handledRequest.current = request
    onTunerRequestDone?.()
    const model = list?.find((other) => sameModel(other.name, request.model))
    if (model) configure(model)
  })

  /**
   * A model that was replaced while loaded would keep answering as before
   * until Ollama unloads it: unload it now. Resolves to whether it was.
   */
  const unloadReplaced = async (name: string): Promise<boolean> => {
    const stale = inMemory(name)
    if (!stale) return false
    setUnloading((all) => new Set(all).add(stale.name))
    const unloaded = await api.unload(id, stale.name).then(
      () => true,
      () => false,
    )
    if (!unloaded) setUnloading((all) => without(all, stale.name))
    void loadLive().then(recheckLive)
    return unloaded
  }

  const chatAction = (name: string) => {
    const chat = chatLink(connection.chat_url, name)
    return chat
      ? { label: t('toast.open_chat'), href: chat, description: t('models.open_chat_label', { model: name }) }
      : null
  }

  const saved = async (name: string) => {
    tunerSaved.current = true
    setTunerOpen(false)
    setHighlight(name)
    void loadModels()
    // A model saved over no longer runs at the speed measured: the API forgot it.
    void loadBenchmarks()
    const unloaded = await unloadReplaced(name)
    notify(
      'success',
      t(unloaded ? 'toast.tuned_unloaded' : 'toast.tuned', { model: name, server: connection.name }),
      chatAction(name),
    )
  }

  const askDuplicate = (model: LocalModel) => {
    setDuplicating((previous) => ({ model, session: (previous?.session ?? 0) + 1 }))
    setDuplicateOpen(true)
  }

  const duplicated = async (source: string, copy: string) => {
    setDuplicateOpen(false)
    setHighlight(copy)
    void loadModels()
    // A model the copy replaced lost its benchmark with it.
    void loadBenchmarks()
    await unloadReplaced(copy)
    notify('success', t('toast.duplicated', { model: source, copy, server: connection.name }), chatAction(copy))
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
      // Like `ollama rm`: a model still in memory is unloaded first, by the
      // name Ollama lists it under.
      const resident = inMemory(name)
      if (resident) await api.unload(id, resident.name).catch(() => undefined)
      await api.remove(id, name)
      setDeleteOpen(false)
      notify('success', t('toast.deleted', { model: name, server: connection.name }))
      focusWhenLost('models-title')
      await Promise.all([loadModels(), loadLive(), loadBenchmarks()])
    } catch (error) {
      setDeleteError(error)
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
          <ActiveMemoryBar
            running={online ? running : null}
            vramGb={connection.vram_gb}
            ramGb={connection.ram_gb}
            unloading={unloading}
            pinning={pinning}
            onUnload={unload}
            onPin={(name) => void pin(name)}
          />
          <ModelTable
            models={online ? (models?.models ?? null) : null}
            totalSize={models?.total_size ?? 0}
            error={online && modelsError !== null ? errorText(modelsError, t) : null}
            loaded={loaded}
            loading={loading}
            onLoad={(name, keepAlive) => void load(name, keepAlive)}
            highlight={highlight}
            chatUrl={connection.chat_url}
            canPull={online}
            benchmarks={benchmarks}
            benchmarking={benchmarking}
            onBenchmark={(name) => void benchmark(name)}
            onShowBenchmark={(name) => {
              setBenchmarkFailure(null)
              showBenchmark(name)
            }}
            onConfigure={configure}
            onDuplicate={askDuplicate}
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
        loaded={loaded}
        onClose={() => setTunerOpen(false)}
        onSaved={(name) => void saved(name)}
      />

      <DuplicateModelDialog
        open={duplicateOpen}
        connection={connection}
        target={duplicating}
        existing={models?.models ?? []}
        loaded={loaded}
        onClose={() => setDuplicateOpen(false)}
        onDuplicated={(source, copy) => void duplicated(source, copy)}
      />

      <BenchmarkDialog
        open={benchmarkOpen}
        connection={connection}
        model={benchmarkShown}
        result={
          benchmarkShown === null ? null : (benchmarks.find((other) => sameModel(other.model, benchmarkShown)) ?? null)
        }
        running={benchmarking !== null && benchmarkShown !== null && sameModel(benchmarking, benchmarkShown)}
        error={
          benchmarkFailure && benchmarkShown !== null && sameModel(benchmarkFailure.model, benchmarkShown)
            ? benchmarkFailure.error
            : null
        }
        busyElsewhere={benchmarking !== null && (benchmarkShown === null || !sameModel(benchmarking, benchmarkShown))}
        onRun={() => benchmarkShown !== null && void benchmark(benchmarkShown)}
        onClose={() => setBenchmarkOpen(false)}
      />

      <ConfirmDialog
        open={deleteOpen}
        title={rich('delete.title', {
          model: <span className="font-mono [overflow-wrap:anywhere]">{deleting?.name}</span>,
          server: connection.name,
        })}
        confirmLabel={t('delete.confirm')}
        busyLabel={t('delete.busy')}
        busy={deleteBusy}
        error={deleteError === null ? null : errorText(deleteError, t)}
        onConfirm={confirmDelete}
        onClose={() => setDeleteOpen(false)}
      >
        {deleting && (
          <p>
            {rich('delete.body', {
              server: connection.name,
              size: <span className="font-mono text-ink">{format.bytes(deleting.size)}</span>,
            })}{' '}
            {inMemory(deleting.name) && `${t('delete.unload_first')} `}
            {t('delete.again')}
          </p>
        )}
      </ConfirmDialog>
    </>
  )
}
