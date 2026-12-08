import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, type Connection, type Health, type NodeStatus } from '../lib/api'
import { errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { usePolling } from '../lib/usePolling'
import { usePull } from '../lib/usePull'
import { useWake } from '../lib/useWake'
import { CommandPalette, isPaletteShortcut, paletteShortcut, type PaletteAction } from './CommandPalette'
import { ConnectionImport, type ConnectionImportHandle } from './ConnectionImport'
import { ConnectionModal } from './ConnectionModal'
import { FleetView, type FleetViewHandle } from './FleetView'
import { Header } from './Header'
import { NodeView, type NodeViewHandle, type TunerRequest } from './NodeView'
import { PullModelModal } from './PullModelModal'
import { useToast } from './Toasts'

/** Every server is checked this often, each with a short timeout on the API side. */
const STATUS_POLL_MS = 5000
const ACTIVE_KEY = 'llamabarn:connection'
/** "fleet" while the overview of every server shows. */
const VIEW_KEY = 'llamabarn:view'

type View = 'server' | 'fleet'

function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'fleet' ? 'fleet' : 'server'
  } catch {
    return 'server'
  }
}

function storeView(view: View): void {
  try {
    localStorage.setItem(VIEW_KEY, view)
  } catch {
    // Storage turned off: the view of one server shows next time.
  }
}

function storedActive(): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY)
  } catch {
    return null
  }
}

function storeActive(id: string): void {
  try {
    localStorage.setItem(ACTIVE_KEY, id)
  } catch {
    // Private mode or storage turned off: the first server is chosen next time.
  }
}

interface DashboardProps {
  health: Health
  /** At least one. */
  connections: Connection[]
  /** Move focus to the page content: it just replaced the welcome screen. */
  focusOnStart?: boolean
  onConnectionsChange: (connections: Connection[]) => void
  /** Fetch the list again, when another window may have changed it. */
  onReload: () => Promise<void>
}

export function Dashboard({ health, connections, focusOnStart = false, onConnectionsChange, onReload }: DashboardProps) {
  const notify = useToast()
  const { t, setLocale } = useI18n()
  const { setExpert } = useExpertMode()
  const main = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focusOnStart) main.current?.focus()
  }, [focusOnStart])
  const [chosenId, setChosenId] = useState<string | null>(storedActive)
  const active = connections.find((connection) => connection.id === chosenId) ?? connections[0]
  const [view, setView] = useState<View>(storedView)
  const fleet = view === 'fleet'

  useEffect(() => storeActive(active.id), [active.id])
  useEffect(() => storeView(view), [view])
  useEffect(() => {
    document.title = fleet ? t('title.fleet') : t('title.server', { server: active.name })
    return () => {
      document.title = 'LlamaBarn'
    }
  }, [fleet, active.name, t])

  // The button that showed a server goes with the view it was on: focus moves to the new content.
  const focusMain = useRef(false)
  useEffect(() => {
    if (!focusMain.current) return
    focusMain.current = false
    main.current?.focus()
  })
  const showServer = (id: string, moveFocus = false) => {
    setChosenId(id)
    setView('server')
    focusMain.current = moveFocus
  }

  const [statuses, setStatuses] = useState<Readonly<Record<string, NodeStatus>>>({})
  const [serverReachable, setServerReachable] = useState(true)
  const statusRound = useRef(0)
  const latest = useRef({ connections, onReload })
  useEffect(() => {
    latest.current = { connections, onReload }
  })

  const loadStatuses = useCallback(async () => {
    const round = ++statusRound.current
    try {
      const { statuses: list } = await api.statuses()
      if (round !== statusRound.current) return
      setServerReachable(true)
      setStatuses(Object.fromEntries(list.map((status) => [status.id, status])))
      // Servers added or removed elsewhere: fetch the list again.
      const ids = new Set(list.map((status) => status.id))
      const known = latest.current.connections
      if (ids.size !== known.length || known.some((connection) => !ids.has(connection.id))) {
        void latest.current.onReload()
      }
    } catch (error) {
      if (round === statusRound.current && error instanceof ApiError && error.status === 0) setServerReachable(false)
    }
  }, [])
  usePolling(loadStatuses, STATUS_POLL_MS)

  /** Check one server now; resolves to whether it answered. */
  const refreshStatus = useCallback(async (id: string): Promise<boolean> => {
    try {
      const status = await api.status(id)
      setStatuses((all) => ({ ...all, [id]: status }))
      return status.online
    } catch {
      return false
    }
  }, [])

  const { waking, wake, stop: stopWaking, finish: finishWaking } = useWake({
    check: refreshStatus,
    onOnline: (connection) => notify('success', t('toast.online', { server: connection.name })),
    onFailed: (connection, error) =>
      notify('error', t('toast.wake_failed', { server: connection.name, error: errorText(error, t) })),
  })

  // A server that answers the regular check while it is being woken up.
  useEffect(() => {
    for (const connection of connections) {
      if (statuses[connection.id]?.online && waking[connection.id]) finishWaking(connection)
    }
  }, [connections, statuses, waking, finishWaking])

  const node = useRef<NodeViewHandle>(null)
  const overview = useRef<FleetViewHandle>(null)
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([loadStatuses(), node.current?.refresh(), overview.current?.refresh()])
    } finally {
      setRefreshing(false)
    }
  }

  // --- downloads ---------------------------------------------------------------

  const [pullOpen, setPullOpen] = useState(false)
  const pullOpenNow = useRef(pullOpen)
  useEffect(() => {
    pullOpenNow.current = pullOpen
  }, [pullOpen])

  const { state: pull, start: startPull, cancel: cancelPull, reset: resetPull } = usePull({
    onSuccess: (model, target) => {
      node.current?.pulled(target.id, model)
      void overview.current?.refresh()
      if (!pullOpenNow.current) notify('success', t('toast.pulled', { model, server: target.name }))
    },
    onError: (model, error, target) => {
      if (!pullOpenNow.current) {
        notify('error', t('toast.pull_failed', { model, server: target.name, error: errorText(error, t) }))
      }
    },
  })

  const openPull = () => {
    // A result the person already saw (or heard about in a notification) gives way to the form.
    if (pull.phase !== 'running') resetPull()
    setPullOpen(true)
  }

  // --- adding, editing and removing servers ---------------------------------------

  const [editor, setEditor] = useState<{ editing: Connection | null; session: number }>({ editing: null, session: 0 })
  const [editorOpen, setEditorOpen] = useState(false)
  const openEditor = (editing: Connection | null) => {
    setEditor((current) => ({ editing, session: current.session + 1 }))
    setEditorOpen(true)
  }

  const saved = (connection: Connection, added: boolean) => {
    setEditorOpen(false)
    if (added) {
      onConnectionsChange([...connections, connection])
      setChosenId(connection.id)
      notify('success', t('toast.added', { server: connection.name }))
    } else {
      onConnectionsChange(connections.map((other) => (other.id === connection.id ? connection : other)))
      notify('success', t('toast.saved', { server: connection.name }))
    }
    void refreshStatus(connection.id)
  }

  const removed = (connection: Connection) => {
    setEditorOpen(false)
    stopWaking(connection.id)
    // A download to a server LlamaBarn forgets would finish out of sight.
    if (pull.phase === 'running' && pull.connection.id === connection.id) cancelPull()
    setStatuses((all) => {
      const next = { ...all }
      delete next[connection.id]
      return next
    })
    notify('success', t('toast.removed', { server: connection.name }))
    // With none left, the welcome screen takes over.
    onConnectionsChange(connections.filter((other) => other.id !== connection.id))
  }

  // --- import and export ----------------------------------------------------------

  const importer = useRef<ConnectionImportHandle>(null)

  // --- command palette ------------------------------------------------------------

  const [shortcut] = useState(paletteShortcut)
  const [palette, setPalette] = useState({ open: false, session: 0 })
  // Run once the palette has closed, so that a dialog it opens keeps the focus.
  const paletteAction = useRef<PaletteAction | null>(null)
  const [tunerRequest, setTunerRequest] = useState<TunerRequest | null>(null)

  const openPalette = useCallback(() => setPalette((current) => ({ open: true, session: current.session + 1 })), [])
  const hidePalette = useCallback(() => setPalette((current) => ({ ...current, open: false })), [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event, shortcut.apple)) return
      if (document.querySelector('dialog.palette[open]')) {
        event.preventDefault()
        hidePalette()
        return
      }
      // Over another dialog the palette would hide it: the keys are left to the browser.
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      openPalette()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shortcut, openPalette, hidePalette])

  const runPaletteAction = (action: PaletteAction) => {
    switch (action.kind) {
      case 'server':
        showServer(action.id, true)
        break
      case 'fleet':
        setView('fleet')
        focusMain.current = true
        break
      case 'pull':
        openPull()
        break
      case 'add':
        openEditor(null)
        break
      case 'refresh':
        void refresh()
        break
      case 'expert':
        setExpert(action.on)
        break
      case 'language':
        setLocale(action.locale)
        break
      case 'model':
        setView('server')
        setTunerRequest({ connectionId: active.id, model: action.name })
        break
    }
  }

  const closePalette = () => {
    hidePalette()
    const action = paletteAction.current
    paletteAction.current = null
    if (action) runPaletteAction(action)
  }

  const activeStatus = statuses[active.id]

  return (
    <>
      <Header
        connections={connections}
        active={active}
        fleet={fleet}
        statuses={statuses}
        waking={waking}
        onSelect={(id) => showServer(id)}
        onFleet={() => setView('fleet')}
        onAdd={() => openEditor(null)}
        onEdit={openEditor}
        onWake={(connection) => void wake(connection)}
        onImport={() => importer.current?.choose()}
        refreshing={refreshing}
        onRefresh={refresh}
        pull={pull}
        showPull={!pullOpen}
        onShowPull={() => setPullOpen(true)}
        shortcut={shortcut}
        onPalette={openPalette}
      />

      <main ref={main} tabIndex={-1} className="mx-auto max-w-7xl px-4 pb-16 focus:outline-none sm:px-6">
        {!serverReachable && (
          <p role="alert" className="mt-6 rounded-xl border border-alarm/40 bg-alarm/10 px-4 py-3 text-[#ffc2c8]">
            {t('dashboard.lost_contact')}
          </p>
        )}
        {fleet ? (
          <FleetView
            ref={overview}
            connections={connections}
            statuses={statuses}
            waking={waking}
            onOpen={(id) => showServer(id, true)}
            onRetry={refreshStatus}
            onWake={(connection) => void wake(connection)}
            onStopWaking={stopWaking}
          />
        ) : (
          <NodeView
            // A new server, or a new address for it, starts from a clean slate.
            key={`${active.id} ${active.url}`}
            ref={node}
            connection={active}
            status={activeStatus}
            wake={waking[active.id]}
            onPull={openPull}
            onWake={() => void wake(active)}
            onStopWaking={() => stopWaking(active.id)}
            onRecheck={async () => {
              await refreshStatus(active.id)
            }}
            onUnreachable={() => void refreshStatus(active.id)}
            onEdit={() => openEditor(active)}
            tunerRequest={tunerRequest}
            onTunerRequestDone={() => setTunerRequest(null)}
          />
        )}
      </main>

      <footer className="mx-auto flex max-w-7xl flex-wrap gap-x-5 gap-y-1 px-4 pb-8 text-xs text-hay-dim sm:px-6">
        <span>{t('footer.version', { version: health.app_version })}</span>
        {!fleet && activeStatus?.online && activeStatus.version && (
          <span>{t('footer.ollama', { version: activeStatus.version, server: active.name })}</span>
        )}
        <a href="/api/docs" className="underline decoration-rail-strong underline-offset-4 hover:text-hay">
          {t('footer.api')}
        </a>
      </footer>

      <PullModelModal
        open={pullOpen}
        onClose={() => setPullOpen(false)}
        target={active}
        pull={pull}
        onStart={(model) => void startPull(active, model)}
        onCancel={cancelPull}
        onReset={resetPull}
      />

      <ConnectionModal
        open={editorOpen}
        editing={editor.editing}
        session={editor.session}
        connections={connections}
        suggestedUrl={health.local_ollama_url}
        onClose={() => setEditorOpen(false)}
        onSaved={saved}
        onRemoved={removed}
      />

      <CommandPalette
        open={palette.open}
        session={palette.session}
        connections={connections}
        active={active}
        fleet={fleet}
        statuses={statuses}
        waking={waking}
        onChoose={(action) => {
          paletteAction.current = action
          hidePalette()
        }}
        onClose={closePalette}
      />

      <ConnectionImport
        ref={importer}
        onImported={(result) => {
          onConnectionsChange(result.connections)
          void loadStatuses()
        }}
      />
    </>
  )
}
