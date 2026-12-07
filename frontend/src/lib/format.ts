// Sizes use decimal units, like the Ollama CLI.
export function formatBytes(bytes: number): string {
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(bytes >= 1e11 ? 0 : 1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} kB`
  return `${Math.max(0, Math.round(bytes))} B`
}

export function formatRate(bytesPerSecond: number): string {
  return `${(bytesPerSecond / 1e6).toFixed(bytesPerSecond >= 1e8 ? 0 : 1)} MB/s`
}

/** 4:05, 1:02:03 */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  return `${(seconds / 3600).toFixed(1)} h`
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]

export function formatAge(iso: string | null, now = Date.now()): string {
  if (!iso) return '—'
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return '—'
  const seconds = (time - now) / 1000
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
  }
  return 'just now'
}

const dateTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })

export function formatDate(iso: string | null): string {
  const time = iso ? Date.parse(iso) : Number.NaN
  return Number.isNaN(time) ? '' : dateTime.format(time)
}

/** 32768 → 32K, 1048576 → 1M */
export function formatContext(tokens: number): string {
  if (tokens >= 1048576 && tokens % 1048576 === 0) return `${tokens / 1048576}M`
  if (tokens >= 1024 && tokens % 1024 === 0) return `${tokens / 1024}K`
  return tokens.toLocaleString('en')
}

const decimals = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })

export function formatNumber(value: number): string {
  return decimals.format(value)
}

/** Split `host/namespace/model:tag` into the part before the tag and the tag. */
export function splitName(name: string): { base: string; tag: string | null } {
  const colon = name.indexOf(':', name.lastIndexOf('/') + 1)
  return colon === -1 ? { base: name, tag: null } : { base: name.slice(0, colon), tag: name.slice(colon + 1) }
}

/** Ollama compares names case-insensitively, with `latest` as the implicit tag. */
export function sameModel(a: string, b: string): boolean {
  const normalize = (name: string) => {
    const lower = name.trim().toLowerCase()
    return splitName(lower).tag === null ? `${lower}:latest` : lower
  }
  return normalize(a) === normalize(b)
}

/** qwen3:8b + 32768 → qwen3:8b-32k; llama3:latest → llama3:32k */
export function suggestVariantName(model: string, numCtx: number | undefined): string {
  const { base, tag } = splitName(model)
  const suffix = numCtx ? (numCtx % 1024 === 0 ? `${numCtx / 1024}k` : String(numCtx)) : 'tuned'
  const stem = (tag ?? 'latest').replace(/-(\d+k|\d+|tuned)$/i, '')
  return stem === 'latest' ? `${base}:${suffix}` : `${base}:${stem}-${suffix}`
}

export const MODEL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]*$/
