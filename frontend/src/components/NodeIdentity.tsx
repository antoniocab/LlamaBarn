import type { NodeStatus } from '../lib/api'
import { colorHex } from '../lib/connections'
import { useI18n } from '../lib/i18n'
import type { WakeState } from '../lib/useWake'

export type NodeHealth = 'checking' | 'online' | 'offline' | 'waking'

export function nodeHealth(status: NodeStatus | undefined, wake: WakeState | undefined): NodeHealth {
  if (wake?.phase === 'sending' || wake?.phase === 'waiting') return 'waking'
  if (!status) return 'checking'
  return status.online ? 'online' : 'offline'
}

const LABEL = {
  checking: 'health.checking',
  online: 'health.online',
  offline: 'health.offline',
  waking: 'health.waking',
} as const satisfies Record<NodeHealth, string>

const STYLE: Record<NodeHealth, { badge: string; dot: string }> = {
  checking: { badge: 'bg-rail text-hay', dot: 'bg-hay-dim' },
  online: { badge: 'bg-sprout/12 text-sprout', dot: 'bg-sprout' },
  offline: { badge: 'bg-alarm/12 text-alarm', dot: 'bg-alarm' },
  waking: { badge: 'bg-[#fbbf24]/12 text-[#fbbf24]', dot: 'bg-[#fbbf24] motion-safe:animate-pulse' },
}

/** Online, Offline…: always in words, the color only repeats them. */
export function StatusBadge({ health }: { health: NodeHealth }) {
  const { t } = useI18n()
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${STYLE[health].badge}`}
    >
      <span aria-hidden="true" className={`size-1.5 rounded-full ${STYLE[health].dot}`} />
      {t(LABEL[health])}
    </span>
  )
}

/** A server's accent color. Decorative: the name always goes with it. */
export function ColorDot({ color, size = 10 }: { color: string | null | undefined; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-block shrink-0 rounded-full"
      style={{ backgroundColor: colorHex(color), width: size, height: size }}
    />
  )
}
