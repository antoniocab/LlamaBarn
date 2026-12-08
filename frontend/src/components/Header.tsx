import type { CSSProperties } from 'react'
import type { Connection, NodeStatus } from '../lib/api'
import { colorHex } from '../lib/connections'
import { pullPercent, type PullState } from '../lib/usePull'
import type { WakeState } from '../lib/useWake'
import { DownloadIcon, RefreshIcon } from './icons'
import { Logo } from './Logo'
import { NodeSwitcher } from './NodeSwitcher'
import { buttonClass } from './ui'

interface HeaderProps {
  connections: Connection[]
  active: Connection
  statuses: Readonly<Record<string, NodeStatus>>
  waking: Readonly<Record<string, WakeState>>
  onSelect: (id: string) => void
  onAdd: () => void
  onEdit: (connection: Connection) => void
  onWake: (connection: Connection) => void
  refreshing: boolean
  onRefresh: () => void
  pull: PullState
  /** Show the download pill: a pull is running and its window is closed. */
  showPull: boolean
  onShowPull: () => void
}

export function Header({
  connections,
  active,
  statuses,
  waking,
  onSelect,
  onAdd,
  onEdit,
  onWake,
  refreshing,
  onRefresh,
  pull,
  showPull,
  onShowPull,
}: HeaderProps) {
  const percent = pullPercent(pull)
  const status = statuses[active.id]
  return (
    <header
      className="sticky top-0 z-10 border-b border-rail bg-night/85 backdrop-blur-md"
      style={{ '--node': colorHex(active.color) } as CSSProperties}
    >
      {/* The active server's color runs along the top of every screen. */}
      <div aria-hidden="true" className="h-0.5 bg-(--node)" />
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
          statuses={statuses}
          waking={waking}
          onSelect={onSelect}
          onAdd={onAdd}
          onEdit={onEdit}
          onWake={onWake}
        />

        {showPull && pull.phase === 'running' && (
          <button
            type="button"
            onClick={onShowPull}
            className="flex min-w-0 items-center gap-2 rounded-full border border-rail-strong bg-stall py-1 pr-3 pl-2.5 text-xs text-hay hover:border-hay-dim hover:text-ink"
          >
            <DownloadIcon size={14} className="shrink-0 text-ember" />
            <span className="truncate">
              Pulling <span className="font-mono text-ink">{pull.model}</span> to {pull.connection.name}
            </span>
            <span className="font-mono text-ember">{percent === null ? '…' : `${Math.floor(percent)}%`}</span>
          </button>
        )}

        <div className="ml-auto flex items-center">
          <button
            type="button"
            className={buttonClass.icon}
            onClick={onRefresh}
            aria-label="Refresh"
            title="Refresh"
            disabled={refreshing}
          >
            <RefreshIcon className={refreshing ? 'motion-safe:animate-spin' : undefined} />
          </button>
        </div>
      </div>
      <p role="status" className="sr-only">
        {status ? `${active.name} is ${status.online ? 'online' : 'offline'}` : ''}
      </p>
    </header>
  )
}
