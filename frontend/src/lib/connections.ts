// Saved Ollama servers: their colors, how to show them, and the same checks
// the API makes (backend/app/connections.py), so the form can point at a
// problem before sending anything. The API still has the last word.

import type { Connection, ConnectionInput } from './api'

export const PALETTE = [
  { id: 'orange', label: 'Orange', hex: '#f97316' },
  { id: 'amber', label: 'Amber', hex: '#fbbf24' },
  { id: 'lime', label: 'Lime', hex: '#a3e635' },
  { id: 'teal', label: 'Teal', hex: '#2dd4bf' },
  { id: 'sky', label: 'Sky', hex: '#38bdf8' },
  { id: 'indigo', label: 'Indigo', hex: '#818cf8' },
  { id: 'violet', label: 'Violet', hex: '#a78bfa' },
  { id: 'pink', label: 'Pink', hex: '#f472b6' },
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
 * port and no trailing slash. Throws an Error whose message is for people.
 */
export function normalizeUrl(raw: string): string {
  const value = raw.trim()
  if (!value) throw new Error('Enter the URL of the Ollama server.')
  if (/\s/.test(value)) throw new Error('A URL can’t contain spaces.')
  if (value.length > URL_MAX) throw new Error('That URL is too long.')
  const separator = value.indexOf('://')
  if (separator === -1) throw new Error('Start the URL with http:// or https://, e.g. http://192.168.1.50:11434.')
  const scheme = value.slice(0, separator).toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') throw new Error('Only http:// and https:// URLs are supported.')
  const { host, port } = authority(value.slice(separator + 3))
  if (!host || host === '[]') throw new Error('Add the server’s address, e.g. http://192.168.1.50:11434.')
  if (badPort(port)) throw new Error('The port must be a number from 1 to 65535.')
  if (value.includes('?') || value.includes('#')) {
    throw new Error('Remove the ?… or #… part: LlamaBarn needs the server’s base URL.')
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('That doesn’t look like a valid URL.')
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

export function checkName(raw: string): string | null {
  const value = cleanName(raw)
  if (!value) return 'Give the server a name.'
  if (value.length > NAME_MAX) return `Keep the name to ${NAME_MAX} characters or fewer.`
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return 'Use only visible characters in the name.'
  return null
}

export function checkUrl(raw: string): string | null {
  try {
    normalizeUrl(raw)
    return null
  } catch (error) {
    return (error as Error).message
  }
}

export function checkChatUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (/\s/.test(value)) return 'A URL can’t contain spaces.'
  if (value.length > URL_MAX) return 'That URL is too long.'
  const separator = value.indexOf('://')
  const scheme = separator === -1 ? '' : value.slice(0, separator).toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') return 'Start the chat URL with http:// or https://.'
  const { host, port } = authority(value.slice(separator + 3))
  if (!host) return 'Add the chat app’s address, e.g. http://192.168.1.50:3000/?models={model}.'
  if (badPort(port)) return 'The port must be a number from 1 to 65535.'
  return null
}

export function checkMac(raw: string): string | null {
  const value = raw.trim()
  if (!value || MAC.test(value)) return null
  return 'Use six pairs of hex digits, like AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF.'
}

export function checkBroadcast(raw: string): string | null {
  const value = raw.trim()
  if (!value || IPV4.test(value)) return null
  return 'Enter an IPv4 address, such as 192.168.1.255.'
}

export type Field = keyof ConnectionInput
export type FieldErrors = Partial<Record<Field, string>>
/** The order of the fields in the form, to find the first one with a problem. */
export const FIELDS: Field[] = ['name', 'url', 'color', 'chat_url', 'mac_address', 'wol_broadcast']

export interface ConnectionValues {
  name: string
  url: string
  color: string
  chat_url: string
  mac_address: string
  wol_broadcast: string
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
      errors.url = `This server is already added as “${other.name}”.`
    }
    if (!errors.name && name && other.name.toLowerCase() === name) {
      errors.name = `There’s already a server named “${other.name}”.`
    }
  }
  return errors
}

/** Every problem in the form, field by field. */
export function validateConnection(values: ConnectionValues, saved: Connection[], exclude?: string): FieldErrors {
  const errors: FieldErrors = {}
  const set = (field: Field, message: string | null) => {
    if (message) errors[field] = message
  }
  set('name', checkName(values.name))
  set('url', checkUrl(values.url))
  set('chat_url', checkChatUrl(values.chat_url))
  set('mac_address', checkMac(values.mac_address))
  set('wol_broadcast', checkBroadcast(values.wol_broadcast))
  const duplicates = findDuplicates(values, saved, exclude)
  if (!errors.name && duplicates.name) errors.name = duplicates.name
  if (!errors.url && duplicates.url) errors.url = duplicates.url
  return errors
}

/** What to send: trimmed, with empty optional fields as null. */
export function toInput(values: ConnectionValues): ConnectionInput {
  const optional = (value: string) => value.trim() || null
  return {
    name: cleanName(values.name),
    url: values.url.trim(),
    color: optional(values.color),
    chat_url: optional(values.chat_url),
    mac_address: optional(values.mac_address),
    wol_broadcast: optional(values.wol_broadcast),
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
