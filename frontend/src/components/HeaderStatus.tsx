import type { Health } from '../lib/api'
import { pullPercent, type PullState } from '../lib/usePull'
import { DownloadIcon, RefreshIcon } from './icons'
import { Logo } from './Logo'
import { buttonClass } from './ui'

interface HeaderStatusProps {
  health: Health | null
  /** false when the LlamaBarn server itself does not answer */
  serverReachable: boolean
  refreshing: boolean
  onRefresh: () => void
  pull: PullState
  /** Show the download pill: a pull is running and its window is closed. */
  showPull: boolean
  onShowPull: () => void
}

export function HeaderStatus({
  health,
  serverReachable,
  refreshing,
  onRefresh,
  pull,
  showPull,
  onShowPull,
}: HeaderStatusProps) {
  const percent = pullPercent(pull)
  return (
    <header className="sticky top-0 z-10 border-b border-rail bg-night/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <Logo size={36} />
          <p className="text-[1.375rem] leading-none font-semibold tracking-[-0.01em]">
            <span className="text-ink">Llama</span>
            <span className="text-ember">Barn</span>
          </p>
        </div>

        {showPull && pull.phase === 'running' && (
          <button
            type="button"
            onClick={onShowPull}
            className="flex min-w-0 items-center gap-2 rounded-full border border-rail-strong bg-stall py-1 pr-3 pl-2.5 text-xs text-hay hover:border-hay-dim hover:text-ink"
          >
            <DownloadIcon size={14} className="shrink-0 text-ember" />
            <span className="truncate">
              Pulling <span className="font-mono text-ink">{pull.model}</span>
            </span>
            <span className="font-mono text-ember">{percent === null ? '…' : `${Math.floor(percent)}%`}</span>
          </button>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          <ConnectionStatus health={health} serverReachable={serverReachable} />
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
    </header>
  )
}

function ConnectionStatus({ health, serverReachable }: { health: Health | null; serverReachable: boolean }) {
  const connected = serverReachable && health?.connected === true
  let label = 'Checking Ollama…'
  if (!serverReachable) label = 'LlamaBarn server unreachable'
  else if (health) label = health.connected ? `Ollama ${health.version ?? ''}`.trim() : 'Ollama unreachable'

  return (
    <p role="status" className="flex items-center gap-2.5 pr-1.5" title={connected ? undefined : (health?.error ?? undefined)}>
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${
          health === null && serverReachable
            ? 'bg-hay-dim'
            : connected
              ? 'bg-sprout shadow-[0_0_0_3px_rgb(61_214_140/0.18)]'
              : 'bg-alarm shadow-[0_0_0_3px_rgb(255_107_120/0.2)]'
        }`}
      />
      <span className="text-ink">{label}</span>
      {health?.ollama_url && (
        <span className="hidden font-mono text-xs text-hay md:inline">{health.ollama_url}</span>
      )}
    </p>
  )
}
