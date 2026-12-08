// Typed client for the LlamaBarn API (backend/app/main.py). Every call goes to
// this same origin; model calls name the saved Ollama server they are for.

export interface Health {
  status: string
  app_version: string
  /** How many Ollama servers are saved. */
  connections: number
  /** Where an Ollama on the LlamaBarn machine would be, to suggest it. */
  local_ollama_url: string
}

export interface Connection {
  id: string
  name: string
  url: string
  color: string | null
  chat_url: string | null
  mac_address: string | null
  wol_broadcast: string | null
}

/** What the add and edit forms send; optional fields may be empty strings. */
export type ConnectionInput = Omit<Connection, 'id'>

export interface NodeStatus {
  id: string
  online: boolean
  version: string | null
  error: string | null
  hint: string | null
}

export interface TestResult {
  ok: boolean
  /** The URL as LlamaBarn would save it. */
  url: string
  version: string | null
  error: string | null
  hint: string | null
}

export interface WakeResult {
  status: string
  mac_address: string
  broadcast: string
  port: number
}

export interface RunningModel {
  name: string
  size: number
  size_vram: number
  size_ram: number
  vram_percent: number
  family: string | null
  parameter_size: string | null
  quantization_level: string | null
  context_length: number | null
  expires_at: string | null
  /** Seconds until keep_alive unloads the model; negative while unloading. */
  expires_in: number | null
  keep_alive_forever: boolean
}

export interface RunningModels {
  models: RunningModel[]
  total_size: number
  total_vram: number
}

export interface LocalModel {
  name: string
  size: number
  digest: string | null
  modified_at: string | null
  family: string | null
  families: string[]
  parameter_size: string | null
  quantization_level: string | null
  format: string | null
  parent_model: string | null
  remote_host: string | null
}

export interface Models {
  models: LocalModel[]
  total_size: number
}

export type ParameterValue = string | number | boolean

export interface ModelDetails {
  name: string
  parameters: Record<string, ParameterValue | ParameterValue[]>
  system: string | null
  family: string | null
  parameter_size: string | null
  quantization_level: string | null
  format: string | null
  architecture: string | null
  /** Longest context the model was trained for. */
  context_length: number | null
  parameter_count: number | null
  capabilities: string[]
  modified_at: string | null
}

export interface TuneParameters {
  num_ctx?: number
  temperature?: number
  top_p?: number
  top_k?: number
  repeat_penalty?: number
  num_gpu?: number
}

export interface TuneRequest {
  model: string
  name: string
  parameters: TuneParameters
  system?: string
}

export interface PullEvent {
  status?: string
  digest?: string
  total?: number
  completed?: number
  error?: string
}

export class ApiError extends Error {
  readonly status: number
  /** Messages for single form fields, when the API names them (422 and 409). */
  readonly fields: Record<string, string>

  constructor(status: number, message: string, fields: Record<string, string> = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.fields = fields
  }

  /** The Ollama server did not answer (502) or not in time (504). */
  get unreachable(): boolean {
    return this.status === 502 || this.status === 504
  }
}

const UNREACHABLE = 'Cannot reach the LlamaBarn server. Check that it is running.'

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

async function send(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (isAbort(error)) throw error
    throw new ApiError(0, UNREACHABLE)
  }
  if (!response.ok) throw await errorFrom(response)
  return response
}

async function errorFrom(response: Response): Promise<ApiError> {
  let message = `The server answered ${response.status} ${response.statusText}`.trim()
  const fields: Record<string, string> = {}
  try {
    const data = (await response.json()) as { detail?: unknown; errors?: unknown } | null
    const detail = data?.detail
    if (typeof detail === 'string') {
      message = detail
    } else if (Array.isArray(detail)) {
      // FastAPI validation errors: [{ loc, msg, type }, ...]
      const messages = detail.map((item) => (item as { msg?: unknown }).msg).filter((m) => typeof m === 'string')
      if (messages.length) message = messages.join('; ')
    }
    if (data?.errors && typeof data.errors === 'object') {
      for (const [field, text] of Object.entries(data.errors)) {
        if (typeof text === 'string') fields[field] = text
      }
    }
  } catch {
    // Not JSON: keep the status line.
  }
  return new ApiError(response.status, message, fields)
}

async function json<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await send(path, method, body)
  return (await response.json()) as T
}

/** `/api/models?connection_id=…` */
function on(connectionId: string, path: string): string {
  return `${path}?connection_id=${encodeURIComponent(connectionId)}`
}

function connectionPath(id: string, rest = ''): string {
  return `/api/connections/${encodeURIComponent(id)}${rest}`
}

/**
 * Download a model, calling `onEvent` for each progress event. Resolves when
 * Ollama reports success; rejects with ApiError on failure, or with an
 * AbortError when `signal` aborts (which also stops the download in Ollama).
 */
async function pull(
  connectionId: string,
  model: string,
  signal: AbortSignal,
  onEvent: (event: PullEvent) => void,
): Promise<void> {
  const response = await send(on(connectionId, '/api/models/pull'), 'POST', { model }, signal)
  if (!response.body) throw new ApiError(0, 'This browser cannot read streamed responses.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let succeeded = false
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let end: number
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('')
        if (!data) continue // heartbeat comment
        const event = JSON.parse(data) as PullEvent
        if (event.error) throw new ApiError(502, event.error)
        if (event.status === 'success') succeeded = true
        onEvent(event)
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (!succeeded) throw new ApiError(502, 'The download ended before Ollama confirmed it.')
}

export const api = {
  health: () => json<Health>('/api/health'),

  connections: () => json<{ connections: Connection[] }>('/api/connections'),
  createConnection: (input: ConnectionInput) => json<Connection>('/api/connections', 'POST', input),
  updateConnection: (id: string, input: ConnectionInput) => json<Connection>(connectionPath(id), 'PUT', input),
  deleteConnection: (id: string) => json<{ status: string; id: string }>(connectionPath(id), 'DELETE'),
  testConnection: (url: string) => json<TestResult>('/api/connections/test', 'POST', { url }),
  statuses: () => json<{ statuses: NodeStatus[] }>('/api/connections/status'),
  status: (id: string) => json<NodeStatus>(connectionPath(id, '/status')),
  // An empty JSON body: the API refuses anything a plain web form could send.
  wake: (id: string) => json<WakeResult>(connectionPath(id, '/wake'), 'POST', {}),

  running: (connectionId: string) => json<RunningModels>(on(connectionId, '/api/ps')),
  unload: (connectionId: string, model: string) =>
    json<{ status: string }>(on(connectionId, '/api/unload'), 'POST', { model }),
  models: (connectionId: string) => json<Models>(on(connectionId, '/api/models')),
  show: (connectionId: string, model: string) =>
    json<ModelDetails>(on(connectionId, '/api/models/show'), 'POST', { model }),
  tune: (connectionId: string, request: TuneRequest) =>
    json<{ status: string; model: string }>(on(connectionId, '/api/models/tune'), 'POST', request),
  remove: (connectionId: string, model: string) =>
    json<{ status: string }>(on(connectionId, '/api/models'), 'DELETE', { model }),
  pull,
}
