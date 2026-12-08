import type { CSSProperties } from 'react'
import type { Connection, NodeStatus } from '../lib/api'
import { colorHex } from '../lib/connections'
import { useI18n } from '../lib/i18n'
import { pullPercent, type PullState } from '../lib/usePull'
import type { WakeState } from '../lib/useWake'
import { DownloadIcon, RefreshIcon, SearchIcon } from './icons'
import { Logo } from './Logo'
import { NodeSwitcher } from './NodeSwitcher'
import { ExpertToggle, LanguageSelect } from './Preferences'
import { buttonClass } from './ui'

interface HeaderProps {
  connections: Connection[]
  active: Connection
  /** The overview of every server is showing, not `active` alone. */
  fleet: boolean
  statuses: Readonly<Record<string, NodeStatus>>
  waking: Readonly<Record<string, WakeState>>
  onSelect: (id: string) => void
  onFleet: () => void
  onAdd: () => void
  onEdit: (connection: Connection) => void
  onWake: (connection: Connection) => void
  /** Choose an export file to add its servers. */
  onImport: () => void
  refreshing: boolean
  onRefresh: () => void
  pull: PullState
  /** Show the download pill: a pull is running and its window is closed. */
  showPull: boolean
  onShowPull: () => void
  /** The keys that open the command palette, as shown and for aria-keyshortcuts. */
  shortcut: { label: string; keys: string }
  onPalette: () => void
}

export function Header({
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
  refreshing,
  onRefresh,
  pull,
  showPull,
  onShowPull,
  shortcut,
  onPalette,
}: HeaderProps) {
  const { t, rich, format } = useI18n()
  const percent = pullPercent(pull)
  const status = fleet ? undefined : statuses[active.id]
  // Every server's color side by side on the overview.
  const share = 100 / connections.length
  const colors = connections
    .map((connection, index) => `${colorHex(connection.color)} ${index * share}% ${(index + 1) * share}%`)
    .join(', ')
  return (
    <header
      className="sticky top-0 z-10 border-b border-rail bg-night/85 backdrop-blur-md"
      style={{ '--node': colorHex(active.color) } as CSSProperties}
    >
      {/* The active server's color runs along the top of every screen. */}
      <div
        aria-hidden="true"
        className="h-0.5 bg-(--node)"
        style={fleet ? { backgroundImage: `linear-gradient(to right, ${colors})` } : undefined}
      />
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-2.5">
          <Logo size={34} />
          <p className="text-[1.375rem] leading-none font-semibold tracking-[-0.01em]">
            <span className="text-ink">Llama</span>
            <span className="text-ember">Barn</span>
          </p>
        </div>

        <NodeSwitcher
          connections={connections}
          active={active}
          fleet={fleet}
          statuses={statuses}
          waking={waking}
          onSelect={onSelect}
          onFleet={onFleet}
          onAdd={onAdd}
          onEdit={onEdit}
          onWake={onWake}
          onImport={onImport}
        />

        {showPull && pull.phase === 'running' && (
          <button
            type="button"
            onClick={onShowPull}
            className="flex min-w-0 items-center gap-2 rounded-full border border-rail-strong bg-stall py-1 pr-3 pl-2.5 text-xs text-hay hover:border-hay-dim hover:text-ink"
          >
            <DownloadIcon size={14} className="shrink-0 text-ember" />
            <span className="truncate">
              {rich('header.pulling', {
                model: <span className="font-mono text-ink">{pull.model}</span>,
                server: pull.connection.name,
              })}
            </span>
            <span className="font-mono text-ember">{percent === null ? '…' : format.percent(Math.floor(percent) / 100)}</span>
          </button>
        )}

        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            onClick={onPalette}
            aria-label={t('header.palette_label', { shortcut: shortcut.label })}
            aria-keyshortcuts={shortcut.keys}
            title={t('header.palette_label', { shortcut: shortcut.label })}
            className="mr-1.5 inline-flex h-9 items-center gap-2 rounded-lg border border-rail-strong px-2.5 text-hay transition-colors hover:border-hay-dim hover:text-ink"
          >
            <SearchIcon size={15} />
            <kbd className="hidden font-sans text-xs sm:inline">{shortcut.label}</kbd>
          </button>
          <ExpertToggle />
          <LanguageSelect />
          <button
            type="button"
            className={buttonClass.icon}
            onClick={onRefresh}
            aria-label={t('header.refresh')}
            title={t('header.refresh')}
            disabled={refreshing}
          >
            <RefreshIcon className={refreshing ? 'motion-safe:animate-spin' : undefined} />
          </button>
        </div>
      </div>
      <p role="status" className="sr-only">
        {status ? t(status.online ? 'header.online' : 'header.offline', { server: active.name }) : ''}
      </p>
    </header>
  )
}
