import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, type Connection, type Health, type NodeStatus } from '../lib/api'
import { usePolling } from '../lib/usePolling'
import { usePull } from '../lib/usePull'
import { useWake } from '../lib/useWake'
import { ConnectionModal } from './ConnectionModal'
import { Header } from './Header'
import { NodeView, type NodeViewHandle } from './NodeView'
import { PullModelModal } from './PullModelModal'
import { useToast } from './Toasts'

/** Every server is checked this often, each with a short timeout on the API side. */
const STATUS_POLL_MS = 5000
const ACTIVE_KEY = 'llamabarn:connection'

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
  const main = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focusOnStart) main.current?.focus()
  }, [focusOnStart])
  const [chosenId, setChosenId] = useState<string | null>(storedActive)
  const active = connections.find((connection) => connection.id === chosenId) ?? connections[0]

  useEffect(() => storeActive(active.id), [active.id])
  useEffect(() => {
    document.title = `${active.name} – LlamaBarn`
    return () => {
      document.title = 'LlamaBarn'
    }
  }, [active.name])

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
    onOnline: (connection) => notify('success', `${connection.name} is online`),
    onFailed: (connection, message) => notify('error', `Couldn’t wake ${connection.name}: ${message}`),
  })

  // A server that answers the regular check while it is being woken up.
  useEffect(() => {
    for (const connection of connections) {
      if (statuses[connection.id]?.online && waking[connection.id]) finishWaking(connection)
    }
  }, [connections, statuses, waking, finishWaking])

  const node = useRef<NodeViewHandle>(null)
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([loadStatuses(), node.current?.refresh()])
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
      if (!pullOpenNow.current) notify('success', `Pulled ${model} to ${target.name}`)
    },
    onError: (model, message, target) => {
      if (!pullOpenNow.current) notify('error', `Couldn’t pull ${model} to ${target.name}: ${message}`)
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
      notify('success', `Added ${connection.name}`)
    } else {
      onConnectionsChange(connections.map((other) => (other.id === connection.id ? connection : other)))
      notify('success', `Saved ${connection.name}`)
    }
    void refreshStatus(connection.id)
  }

  const removed = (connection: Connection) => {
    setEditorOpen(false)
    stopWaking(connection.id)
    setStatuses((all) => {
      const next = { ...all }
      delete next[connection.id]
      return next
    })
    notify('success', `Removed ${connection.name}`)
    // With none left, the welcome screen takes over.
    onConnectionsChange(connections.filter((other) => other.id !== connection.id))
  }

  const activeStatus = statuses[active.id]

  return (
    <>
      <Header
        connections={connections}
        active={active}
        statuses={statuses}
        waking={waking}
        onSelect={setChosenId}
        onAdd={() => openEditor(null)}
        onEdit={openEditor}
        onWake={(connection) => void wake(connection)}
        refreshing={refreshing}
        onRefresh={refresh}
        pull={pull}
        showPull={!pullOpen}
        onShowPull={() => setPullOpen(true)}
      />

      <main ref={main} tabIndex={-1} className="mx-auto max-w-7xl px-4 pb-16 focus:outline-none sm:px-6">
        {!serverReachable && (
          <p role="alert" className="mt-6 rounded-xl border border-alarm/40 bg-alarm/10 px-4 py-3 text-[#ffc2c8]">
            Lost contact with the LlamaBarn server. Trying again every few seconds…
          </p>
        )}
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
        />
      </main>

      <footer className="mx-auto flex max-w-7xl flex-wrap gap-x-5 gap-y-1 px-4 pb-8 text-xs text-hay-dim sm:px-6">
        <span>LlamaBarn {health.app_version}</span>
        {activeStatus?.online && activeStatus.version && (
          <span>
            Ollama {activeStatus.version} on {active.name}
          </span>
        )}
        <a href="/api/docs" className="underline decoration-rail-strong underline-offset-4 hover:text-hay">
          API reference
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
    </>
  )
}
