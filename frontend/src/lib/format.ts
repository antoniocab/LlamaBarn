import type { Translate } from './i18n'
import { GB, KB, MB, TB } from './memory'

/** Numbers, sizes, times and dates in one language. Get it from `useI18n().format`. */
export interface Format {
  /** Binary units, as LlamaBarn counts memory (1 GB = 1024³ bytes): 5 × 1024³ bytes → 5.0 GB. */
  bytes: (bytes: number) => string
  /** A server's memory as people set it, in GB with up to one decimal: 24 GB, 7.5 GB. */
  gigabytes: (gb: number) => string
  /** Memory in use out of a server's, both in the GB of `bytes`: 22.8 / 24 GB. */
  usage: (bytes: number, capacityGb: number) => string
  /** Download speed, in the MB of `bytes`: 12.5 MB/s. */
  rate: (bytesPerSecond: number) => string
  /** 45 s, 3 min, 1.5 h */
  duration: (seconds: number) => string
  /** 3 hours ago, yesterday… */
  age: (iso: string | null, now?: number) => string
  date: (iso: string | null) => string
  /** 32768 → 32K, 1048576 → 1M */
  context: (tokens: number) => string
  number: (value: number) => string
  /** 0.45 → 45% ("45 %" in Spanish) */
  percent: (fraction: number) => string
  /** 883249 → 883.2K, 3000000 → 3M: for counts such as downloads. */
  compact: (value: number) => string
  /** 42.34 → 42.3 tok/s */
  tokensPerSecond: (value: number) => string
  /** 850 → 850 ms, 12345 → 12.3 s, 95000 → 1.6 min */
  milliseconds: (ms: number) => string
  /** 5 minutes, 1 hour: for durations people choose. */
  minutes: (count: number) => string
  hours: (count: number) => string
  /** a, b and c */
  list: (items: string[]) => string
  /** The character the language writes between whole and decimal part. */
  decimalSeparator: string
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]

export function createFormat(locale: string, t: Translate): Format {
  const fixed = (digits: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const whole = fixed(0)
  const oneDecimal = fixed(1)
  const twoDecimals = fixed(2)
  const upToOneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const decimals = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const grouped = new Intl.NumberFormat(locale)
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
  const minutes = new Intl.NumberFormat(locale, { style: 'unit', unit: 'minute', unitDisplay: 'long' })
  const hours = new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', unitDisplay: 'long' })
  const list = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' })
  const decimalSeparator = new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.'

  return {
    bytes: (bytes) => {
      if (bytes >= TB) return `${twoDecimals.format(bytes / TB)} TB`
      if (bytes >= GB) return `${(bytes >= 100 * GB ? whole : oneDecimal).format(bytes / GB)} GB`
      if (bytes >= MB) return `${whole.format(bytes / MB)} MB`
      if (bytes >= KB) return `${whole.format(bytes / KB)} KB`
      return `${whole.format(Math.max(0, bytes))} B`
    },
    gigabytes: (gb) => `${upToOneDecimal.format(gb)} GB`,
    usage: (bytes, capacityGb) =>
      `${oneDecimal.format(Math.max(0, bytes) / GB)} / ${upToOneDecimal.format(capacityGb)} GB`,
    rate: (bytesPerSecond) =>
      `${(bytesPerSecond >= 100 * MB ? whole : oneDecimal).format(bytesPerSecond / MB)} MB/s`,
    duration: (seconds) => {
      if (seconds < 60) return t('unit.seconds', { value: whole.format(Math.max(1, seconds)) })
      if (seconds < 3600) return t('unit.minutes', { value: whole.format(seconds / 60) })
      return t('unit.hours', { value: oneDecimal.format(seconds / 3600) })
    },
    age: (iso, now = Date.now()) => {
      if (!iso) return '—'
      const time = Date.parse(iso)
      if (Number.isNaN(time)) return '—'
      const seconds = (time - now) / 1000
      for (const [unit, size] of UNITS) {
        if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
      }
      return t('time.just_now')
    },
    date: (iso) => {
      const time = iso ? Date.parse(iso) : Number.NaN
      return Number.isNaN(time) ? '' : dateTime.format(time)
    },
    context: (tokens) => {
      if (tokens >= 1048576 && tokens % 1048576 === 0) return `${tokens / 1048576}M`
      if (tokens >= 1024 && tokens % 1024 === 0) return `${tokens / 1024}K`
      return grouped.format(tokens)
    },
    number: (value) => decimals.format(value),
    percent: (fraction) => percent.format(fraction),
    compact: (value) => compact.format(value),
    tokensPerSecond: (value) =>
      t('unit.tokens_per_second', { value: (value >= 1000 ? whole : oneDecimal).format(value) }),
    milliseconds: (ms) => {
      if (ms < 1000) return t('unit.milliseconds', { value: whole.format(Math.max(0, ms)) })
      if (ms < 60_000) return t('unit.seconds', { value: oneDecimal.format(ms / 1000) })
      return t('unit.minutes', { value: oneDecimal.format(ms / 60_000) })
    },
    minutes: (count) => minutes.format(count),
    hours: (count) => hours.format(count),
    list: (items) => list.format(items),
    decimalSeparator,
  }
}

/** 4:05, 1:02:03 */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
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

/**
 * A free name for a copy: qwen3:8b → qwen3:8b-copy, llama3:latest → llama3:copy,
 * then -copy-2, -copy-3… while one is taken.
 */
export function suggestCopyName(model: string, taken: readonly string[]): string {
  const { base, tag } = splitName(model)
  const stem = !tag || tag.toLowerCase() === 'latest' ? `${base}:copy` : `${base}:${tag}-copy`
  let candidate = stem
  for (let n = 2; taken.some((name) => sameModel(name, candidate)); n += 1) candidate = `${stem}-${n}`
  return candidate
}

export const MODEL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]*$/
