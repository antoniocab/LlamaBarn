// Saved Ollama servers: their colors, how to show them, and the same checks
// the API makes (backend/app/connections.py), so the form can point at a
// problem before sending anything. The API still has the last word.
// Problems are codes, as the API sends them: the form says them in the
// reader's language (problem.* in src/locales).

import type { Connection, ConnectionInput } from './api'
import type { FieldProblem } from './errors'

/** Each color's name is `color.<id>` in the translations. */
export const PALETTE = [
  { id: 'orange', hex: '#f97316' },
  { id: 'amber', hex: '#fbbf24' },
  { id: 'lime', hex: '#a3e635' },
  { id: 'teal', hex: '#2dd4bf' },
  { id: 'sky', hex: '#38bdf8' },
  { id: 'indigo', hex: '#818cf8' },
  { id: 'violet', hex: '#a78bfa' },
  { id: 'pink', hex: '#f472b6' },
] as const

export type ColorId = (typeof PALETTE)[number]['id']

/** For a connection saved without a color. */
const NEUTRAL = '#7d8ca3'

export function colorHex(color: string | null | undefined): string {
  return PALETTE.find((swatch) => swatch.id === color)?.hex ?? NEUTRAL
}

/** The first color no other server uses yet, so each one is told apart at a glance. */
export function defaultColor(connections: Pick<Connection, 'color'>[]): ColorId {
  const used = new Set(connections.map((connection) => connection.color))
  return (PALETTE.find((swatch) => !used.has(swatch.id)) ?? PALETTE[connections.length % PALETTE.length]).id
}

const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' }

/** `192.168.1.50:11434`, with the scheme's default port spelled out. */
export function shortHost(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.hostname}:${parsed.port || DEFAULT_PORTS[parsed.protocol] || '80'}`
  } catch {
    return url
  }
}

/** A value that can't be used, and why. */
export class ProblemError extends Error {
  readonly problem: FieldProblem

  constructor(code: string, params?: Record<string, string | number>) {
    super(code)
    this.name = 'ProblemError'
    this.problem = params ? { code, params } : { code }
  }
}

function problem(code: string, params?: Record<string, string | number>): FieldProblem {
  return params ? { code, params } : { code }
}

export const NAME_MAX = 40
const URL_MAX = 2048
const MAC = /^[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}$/
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

export function cleanName(raw: string): string {
  return raw.trim().split(/\s+/).filter(Boolean).join(' ')
}

/** `host[:port]` of a URL as typed, to explain what is wrong with it. */
function authority(afterScheme: string): { host: string; port: string | null } {
  const hostPort = afterScheme.split(/[/?#]/, 1)[0].split('@').pop() ?? ''
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']')
    const rest = close === -1 ? '' : hostPort.slice(close + 1)
    return { host: close === -1 ? hostPort : hostPort.slice(0, close + 1), port: rest.startsWith(':') ? rest.slice(1) : null }
  }
  const colon = hostPort.lastIndexOf(':')
  return colon === -1 ? { host: hostPort, port: null } : { host: hostPort.slice(0, colon), port: hostPort.slice(colon + 1) }
}

function badPort(port: string | null): boolean {
  if (port === null || port === '') return false
  return !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535
}

/**
 * `http://host[:port][/path]` with a lowercase scheme and host, no default
 * port and no trailing slash. Throws a ProblemError with the problem's code.
 */
export function normalizeUrl(raw: string): string {
  const value = raw.trim()
  if (!value) throw new ProblemError('url_required')
  if (/\s/.test(value)) throw new ProblemError('url_spaces')
  if (value.length > URL_MAX) throw new ProblemError('url_too_long')
  const separator = value.indexOf('://')
  if (separator === -1) throw new ProblemError('url_no_scheme')
  const scheme = value.slice(0, separator).toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') throw new ProblemError('url_bad_scheme')
  const { host, port } = authority(value.slice(separator + 3))
  if (!host || host === '[]') throw new ProblemError('url_no_host')
  if (badPort(port)) throw new ProblemError('url_bad_port')
  if (value.includes('?') || value.includes('#')) throw new ProblemError('url_query')
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ProblemError('url_invalid')
  }
  const credentials = parsed.username ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@` : ''
  const path = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.protocol}//${credentials}${parsed.host}${path}`
}

/** The URL without `user:password@`: two URLs that differ only there are the same server. */
export function serverKey(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return url
  }
}

export function checkName(raw: string): FieldProblem | null {
  const value = cleanName(raw)
  if (!value) return problem('name_required')
  if (value.length > NAME_MAX) return problem('name_too_long', { max: NAME_MAX })
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return problem('name_invisible')
  return null
}

export function checkUrl(raw: string): FieldProblem | null {
  try {
    normalizeUrl(raw)
    return null
  } catch (error) {
    return error instanceof ProblemError ? error.problem : problem('url_invalid')
  }
}

export function checkChatUrl(raw: string): FieldProblem | null {
  const value = raw.trim()
  if (!value) return null
  if (/\s/.test(value)) return problem('url_spaces')
  if (value.length > URL_MAX) return problem('url_too_long')
  const separator = value.indexOf('://')
  const scheme = separator === -1 ? '' : value.slice(0, separator).toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') return problem('chat_url_no_scheme')
  const { host, port } = authority(value.slice(separator + 3))
  if (!host) return problem('chat_url_no_host')
  if (badPort(port)) return problem('url_bad_port')
  return null
}

export function checkMac(raw: string): FieldProblem | null {
  const value = raw.trim()
  if (!value || MAC.test(value)) return null
  return problem('mac_invalid')
}

export function checkBroadcast(raw: string): FieldProblem | null {
  const value = raw.trim()
  if (!value || IPV4.test(value)) return null
  return problem('broadcast_invalid')
}

/** The most VRAM or RAM a server can be given, in GB. */
export const MEMORY_GB_MAX = 4096
// Digits, and at most two decimals after a point or a comma. "1,024" or "1.024"
// could mean a thousand: they are refused rather than guessed.
const GB = /^[0-9]+(?:[.,][0-9]{1,2})?$/

/**
 * GB of VRAM or RAM as typed, with a decimal point or comma, rounded to one
 * decimal. Null when left empty, NaN when it isn't a number of GB the API takes.
 */
export function parseGb(raw: string): number | null {
  const value = raw.trim()
  if (!value) return null
  const gb = GB.test(value) ? Math.round(Number(value.replace(',', '.')) * 10) / 10 : Number.NaN
  return gb > 0 && gb <= MEMORY_GB_MAX ? gb : Number.NaN
}

/** GB as the form shows them, with the language's decimal sign: 24, 7,5. */
export function gbText(gb: number | null, decimalSeparator = '.'): string {
  return gb === null ? '' : String(gb).replace('.', decimalSeparator)
}

export function checkGb(raw: string, code: 'vram_invalid' | 'ram_invalid'): FieldProblem | null {
  return Number.isNaN(parseGb(raw)) ? problem(code, { max: MEMORY_GB_MAX }) : null
}

export type Field = keyof ConnectionInput
export type FieldErrors = Partial<Record<Field, FieldProblem>>
/** The order of the fields in the form, to find the first one with a problem. */
export const FIELDS: Field[] = ['name', 'url', 'color', 'chat_url', 'vram_gb', 'ram_gb', 'mac_address', 'wol_broadcast']

export interface ConnectionValues {
  name: string
  url: string
  color: string
  chat_url: string
  mac_address: string
  wol_broadcast: string
  vram_gb: string
  ram_gb: string
}

/** Another saved server with the same URL or the same name (ignoring case and spacing). */
export function findDuplicates(values: ConnectionValues, saved: Connection[], exclude?: string): FieldErrors {
  const errors: FieldErrors = {}
  let url: string | null = null
  try {
    url = serverKey(normalizeUrl(values.url))
  } catch {
    // An invalid URL has its own message.
  }
  const name = cleanName(values.name).toLowerCase()
  for (const other of saved) {
    if (other.id === exclude) continue
    if (!errors.url && url !== null && serverKey(other.url) === url) {
      errors.url = problem('url_duplicate', { name: other.name })
    }
    if (!errors.name && name && other.name.toLowerCase() === name) {
      errors.name = problem('name_duplicate', { name: other.name })
    }
  }
  return errors
}

/** Every problem in the form, field by field. */
export function validateConnection(values: ConnectionValues, saved: Connection[], exclude?: string): FieldErrors {
  const errors: FieldErrors = {}
  const set = (field: Field, found: FieldProblem | null) => {
    if (found) errors[field] = found
  }
  set('name', checkName(values.name))
  set('url', checkUrl(values.url))
  set('chat_url', checkChatUrl(values.chat_url))
  set('mac_address', checkMac(values.mac_address))
  set('wol_broadcast', checkBroadcast(values.wol_broadcast))
  set('vram_gb', checkGb(values.vram_gb, 'vram_invalid'))
  set('ram_gb', checkGb(values.ram_gb, 'ram_invalid'))
  const duplicates = findDuplicates(values, saved, exclude)
  if (!errors.name && duplicates.name) errors.name = duplicates.name
  if (!errors.url && duplicates.url) errors.url = duplicates.url
  return errors
}

/** What to send, once checked: trimmed, GB as numbers, and empty optional fields as null. */
export function toInput(values: ConnectionValues): ConnectionInput {
  const optional = (value: string) => value.trim() || null
  return {
    name: cleanName(values.name),
    url: values.url.trim(),
    color: optional(values.color),
    chat_url: optional(values.chat_url),
    mac_address: optional(values.mac_address),
    wol_broadcast: optional(values.wol_broadcast),
    vram_gb: parseGb(values.vram_gb),
    ram_gb: parseGb(values.ram_gb),
  }
}

/**
 * The chat app's link for a model: `{model}` becomes the URL-encoded name.
 * Null when there is no chat URL, or it would not be an http(s) link.
 */
export function chatLink(chatUrl: string | null | undefined, model: string): string | null {
  if (!chatUrl) return null
  const link = chatUrl.replaceAll('{model}', encodeURIComponent(model))
  try {
    const { protocol } = new URL(link)
    return protocol === 'http:' || protocol === 'https:' ? link : null
  } catch {
    return null
  }
}
