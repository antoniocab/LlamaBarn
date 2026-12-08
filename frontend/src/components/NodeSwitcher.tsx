import { useId, useRef } from 'react'
import { api, type Connection, type NodeStatus } from '../lib/api'
import { shortHost } from '../lib/connections'
import { useI18n } from '../lib/i18n'
import type { WakeState } from '../lib/useWake'
import { CheckIcon, ChevronIcon, DownloadIcon, GridIcon, PencilIcon, PlusIcon, PowerIcon, UploadIcon } from './icons'
import { ColorDot, nodeHealth, StatusBadge } from './NodeIdentity'
import { buttonClass } from './ui'

interface NodeSwitcherProps {
  connections: Connection[]
  active: Connection
  /** The overview of every server is showing. */
  fleet: boolean
  statuses: Readonly<Record<string, NodeStatus>>
  waking: Readonly<Record<string, WakeState>>
  onSelect: (id: string) => void
  /** Show every server at once. */
  onFleet: () => void
  onAdd: () => void
  onEdit: (connection: Connection) => void
  onWake: (connection: Connection) => void
  onImport: () => void
}

/**
 * The server everything on the page is about, and the list to switch to
 * another. The list is a popover: it closes on Esc or a click outside, and
 * the browser places it in the tab order right after the button.
 */
export function NodeSwitcher({
  connections,
  active,
  fleet,
  statuses,
  waking,
  onSelect,
  onFleet,
  onAdd,
  onEdit,
  onWake,
  onImport,
}: NodeSwitcherProps) {
  const { t } = useI18n()
  const panelId = useId()
  const exportHintId = useId()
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
        {fleet ? (
          <>
            <GridIcon size={15} className="shrink-0 text-hay" />
            <span className="min-w-0 truncate font-medium text-ink">{t('switcher.fleet')}</span>
          </>
        ) : (
          <>
            <ColorDot color={active.color} />
            <span className="min-w-0 truncate font-medium text-ink">{active.name}</span>
            <span className="hidden font-mono text-xs text-hay sm:inline">{shortHost(active.url)}</span>
            <StatusBadge health={nodeHealth(statuses[active.id], waking[active.id])} />
          </>
        )}
        <ChevronIcon size={14} className="shrink-0 rotate-90 text-hay" />
        <span className="sr-only">{t('switcher.change')}</span>
      </button>

      <div ref={panel} id={panelId} popover="auto" className="node-panel">
        <div className="border-b border-rail p-1.5">
          <button
            type="button"
            aria-current={fleet || undefined}
            onClick={() => {
              onFleet()
              hide()
            }}
            className={`flex w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-stall-raised ${
              fleet ? 'bg-stall-raised/70' : ''
            }`}
          >
            <GridIcon size={15} className="shrink-0 text-hay" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-ink">{t('switcher.fleet')}</span>
              <span className="block truncate text-xs text-hay">{t('switcher.fleet_hint')}</span>
            </span>
            <CheckIcon size={15} className={`shrink-0 text-ember ${fleet ? '' : 'invisible'}`} />
          </button>
        </div>
        <ul aria-label={t('switcher.list')} className="max-h-[min(26rem,calc(100dvh-12rem))] overflow-y-auto p-1.5">
          {connections.map((connection) => {
            const health = nodeHealth(statuses[connection.id], waking[connection.id])
            const current = !fleet && connection.id === active.id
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
                  aria-label={t('switcher.edit_label', { server: connection.name })}
                  title={t('switcher.edit')}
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
                    {t('switcher.wake')}
                    <span className="sr-only">: {connection.name}</span>
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-1 border-t border-rail p-1.5">
          <button
            type="button"
            className={`${buttonClass.quiet} flex-1 justify-start px-2.5 py-2 text-ink`}
            onClick={() => {
              hideForDialog()
              onAdd()
            }}
          >
            <PlusIcon />
            {t('switcher.add')}
          </button>
          <button
            type="button"
            className={`${buttonClass.quiet} px-2 py-2 text-xs`}
            onClick={() => {
              hideForDialog()
              onImport()
            }}
          >
            <UploadIcon size={14} />
            {t('transfer.import')}
          </button>
          <a
            href={api.exportUrl}
            download
            className={`${buttonClass.quiet} px-2 py-2 text-xs`}
            aria-describedby={exportHintId}
            title={t('transfer.export_description')}
            onClick={hide}
          >
            <DownloadIcon size={14} />
            {t('transfer.export')}
          </a>
          <span id={exportHintId} hidden>
            {t('transfer.export_description')}
          </span>
        </div>
      </div>
    </>
  )
}
