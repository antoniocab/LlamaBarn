import { useId, useRef } from 'react'
import type { Connection, NodeStatus } from '../lib/api'
import { shortHost } from '../lib/connections'
import type { WakeState } from '../lib/useWake'
import { CheckIcon, ChevronIcon, PencilIcon, PlusIcon, PowerIcon } from './icons'
import { ColorDot, nodeHealth, StatusBadge } from './NodeIdentity'
import { buttonClass } from './ui'

interface NodeSwitcherProps {
  connections: Connection[]
  active: Connection
  statuses: Readonly<Record<string, NodeStatus>>
  waking: Readonly<Record<string, WakeState>>
  onSelect: (id: string) => void
  onAdd: () => void
  onEdit: (connection: Connection) => void
  onWake: (connection: Connection) => void
}

/**
 * The server everything on the page is about, and the list to switch to
 * another. The list is a popover: it closes on Esc or a click outside, and
 * the browser places it in the tab order right after the button.
 */
export function NodeSwitcher({
  connections,
  active,
  statuses,
  waking,
  onSelect,
  onAdd,
  onEdit,
  onWake,
}: NodeSwitcherProps) {
  const panelId = useId()
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const hide = () => {
    const element = panel.current
    if (element && typeof element.hidePopover === 'function' && element.matches(':popover-open')) element.hidePopover()
  }
  /** Before a dialog opens from the list: the dialog gives focus back to the button, not to the closed list. */
  const hideForDialog = () => {
    hide()
    trigger.current?.focus()
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        popoverTarget={panelId}
        className="node-trigger inline-flex max-w-full min-w-0 items-center gap-2 rounded-lg border border-rail-strong bg-stall py-1.5 pr-2 pl-2.5 text-sm transition-colors hover:border-hay-dim"
      >
        <ColorDot color={active.color} />
        <span className="min-w-0 truncate font-medium text-ink">{active.name}</span>
        <span className="hidden font-mono text-xs text-hay sm:inline">{shortHost(active.url)}</span>
        <StatusBadge health={nodeHealth(statuses[active.id], waking[active.id])} />
        <ChevronIcon size={14} className="shrink-0 rotate-90 text-hay" />
        <span className="sr-only">: change server</span>
      </button>

      <div ref={panel} id={panelId} popover="auto" className="node-panel">
        <ul aria-label="Ollama servers" className="max-h-[min(26rem,calc(100dvh-8rem))] overflow-y-auto p-1.5">
          {connections.map((connection) => {
            const health = nodeHealth(statuses[connection.id], waking[connection.id])
            const current = connection.id === active.id
            return (
              <li key={connection.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1">
                <button
                  type="button"
                  aria-current={current || undefined}
                  onClick={() => {
                    onSelect(connection.id)
                    hide()
                  }}
                  className={`flex min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-stall-raised ${
                    current ? 'bg-stall-raised/70' : ''
                  }`}
                >
                  <ColorDot color={connection.color} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{connection.name}</span>
                    <span className="block truncate font-mono text-xs text-hay">{shortHost(connection.url)}</span>
                  </span>
                  <StatusBadge health={health} />
                  <CheckIcon size={15} className={`shrink-0 text-ember ${current ? '' : 'invisible'}`} />
                </button>
                <button
                  type="button"
                  className={`${buttonClass.icon} size-8`}
                  aria-label={`Edit ${connection.name}`}
                  title="Edit"
                  onClick={() => {
                    hideForDialog()
                    onEdit(connection)
                  }}
                >
                  <PencilIcon size={15} />
                </button>
                {health === 'offline' && connection.mac_address && (
                  // On a line of its own, under the server's name, so the address keeps its room.
                  <button
                    type="button"
                    className={`${buttonClass.quiet} mb-1.5 ml-6 justify-self-start px-2 py-1`}
                    onClick={(event) => {
                      // The button goes away while the server wakes: keep the keyboard on this row.
                      event.currentTarget.closest('li')?.querySelector('button')?.focus()
                      onWake(connection)
                    }}
                  >
                    <PowerIcon size={14} />
                    Wake Server<span className="sr-only">: {connection.name}</span>
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        <div className="border-t border-rail p-1.5">
          <button
            type="button"
            className={`${buttonClass.quiet} w-full justify-start px-2.5 py-2 text-ink`}
            onClick={() => {
              hideForDialog()
              onAdd()
            }}
          >
            <PlusIcon />
            Add Connection
          </button>
        </div>
      </div>
    </>
  )
}
