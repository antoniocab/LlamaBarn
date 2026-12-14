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
  /** GB of VRAM the server has (1 GB = 1024³ bytes), as people set it: memory use and estimates are compared with it. */
  vram_gb: number | null
  /** GB of system RAM the server has (1 GB = 1024³ bytes), as people set it. */
  ram_gb: number | null
}

/** What the add and edit forms send; optional fields may be empty strings. */
export type ConnectionInput = Omit<Connection, 'id'>

/** Why a server doesn't answer: in English, and as a code with its values to translate. */
export interface Failure {
  error: string | null
  hint: string | null
  error_code?: string | null
  error_params?: Record<string, unknown> | null
}

export interface NodeStatus extends Failure {
  id: string
  online: boolean
  version: string | null
}

export interface TestResult extends Failure {
  ok: boolean
  /** The normalized URL without credentials. */
  url: string
  version: string | null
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
  /** Repeating blocks (layers), from the GGUF metadata. */
  layer_count: number | null
  head_count: number | null
  /** Key/value heads per layer; null when it differs from layer to layer. */
  head_count_kv: number | null
  embedding_length: number | null
  key_length: number | null
  value_length: number | null
  capabilities: string[]
  modified_at: string | null
  /** The Modelfile that would recreate the model, as Ollama prints it. */
  modelfile?: string | null
  /** The prompt template, in Go template syntax. */
  template?: string | null
}

export interface TuneParameters {
  num_ctx?: number
  temperature?: number
  top_p?: number
  top_k?: number
  min_p?: number
  repeat_penalty?: number
  num_gpu?: number
}

export interface TuneRequest {
  model: string
  name: string
  parameters: TuneParameters
  /** Left out: the variant keeps the model's system prompt. Empty: it has none. */
  system?: string
}

/** Settings and a system prompt saved to apply to any model in the tuner. */
export interface SavedPreset {
  id: string
  name: string
  description: string | null
  /** Only the settings the preset sets; null or left out: not set. */
  parameters: { [Key in keyof TuneParameters]?: number | null }
  /** A system prompt to put in the tuner; null leaves the model's own. */
  system: string | null
}

export interface PresetInput {
  name: string
  description: string | null
  parameters: TuneParameters
  system: string | null
}

/** How long a loaded model stays in memory: "5m", "1h", seconds, or -1 until it is unloaded. */
export type KeepAlive = string | number

/** The last speed measured for a model on a server. */
export interface Benchmark {
  connection_id: string
  model: string
  /** Tokens generated per second. */
  gen_tok_s: number
  /** Prompt tokens read per second; null when Ollama didn't time it. */
  prompt_tok_s: number | null
  /** Time to load the model into memory: close to 0 when it was already loaded. */
  load_ms: number
  /** Tokens generated (at most 64). */
  eval_count: number
  total_ms: number
  /** ISO 8601, UTC. */
  measured_at: string
}

/** A GGUF repository on Hugging Face. */
export interface HuggingFaceModel {
  /** owner/name */
  repo_id: string
  downloads: number
  likes: number
  last_modified: string | null
}

/** One model in a repository: a .gguf file, or all the parts of a split one. */
export interface HuggingFaceFile {
  filename: string
  /** Read from the file name, such as Q4_K_M. */
  quant: string | null
  /** Bytes, every part included. */
  size: number | null
  parts: number
  /** What to pull: hf.co/owner/name:QUANT, or the file name. */
  ollama_name: string
}

export interface HuggingFaceFiles {
  repo_id: string
  /** Hugging Face asks people to accept conditions before downloading. */
  gated: boolean
  files: HuggingFaceFile[]
}

export interface PullEvent {
  status?: string
  digest?: string
  total?: number
  completed?: number
  error?: string
  code?: string
  params?: Record<string, unknown>
}

/** A problem with one value, as a code the UI translates and the values in its sentence. */
export interface Problem {
  code: string
  params?: Record<string, unknown>
}

export interface SkippedConnection {
  /** Position in the file, from 0. */
  index: number
  name: string | null
  reason: 'invalid' | 'duplicate'
  errors: Record<string, string>
  error_codes: Record<string, Problem>
}

export interface ImportResult {
  imported: Connection[]
  skipped: SkippedConnection[]
  /** Every saved server after the import. */
  connections: Connection[]
}

interface ErrorDetails {
  /** What went wrong, for the UI to say in the reader's language; the message is English. */
  code?: string | null
  params?: Record<string, unknown> | null
  /** Codes of the problems in `fields`. */
  fieldCodes?: Record<string, Problem>
}

export class ApiError extends Error {
  readonly status: number
  /** Messages for single form fields, when the API names them (422 and 409). */
  readonly fields: Record<string, string>
  readonly code: string | null
  readonly params: Record<string, unknown>
  readonly fieldCodes: Record<string, Problem>

  constructor(status: number, message: string, fields: Record<string, string> = {}, details: ErrorDetails = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.fields = fields
    this.code = details.code ?? null
    this.params = details.params ?? {}
    this.fieldCodes = details.fieldCodes ?? {}
  }

  /** The Ollama server did not answer (502) or not in time (504). */
  get unreachable(): boolean {
    return this.status === 502 || this.status === 504
  }
}

const UNREACHABLE = 'Cannot reach the LlamaBarn server. Check that it is running.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
    throw new ApiError(0, UNREACHABLE, {}, { code: 'llamabarn_unreachable' })
  }
  if (!response.ok) throw await errorFrom(response)
  return response
}

async function errorFrom(response: Response): Promise<ApiError> {
  let message = `The server answered HTTP ${response.status}.`
  const details: ErrorDetails = { code: 'http_status', params: { status: response.status } }
  const fields: Record<string, string> = {}
  const fieldCodes: Record<string, Problem> = {}
  try {
    const data: unknown = await response.json()
    if (isRecord(data)) {
      const detail = data.detail
      if (typeof detail === 'string') {
        message = detail
        // A message of the API's own has a code; Ollama's messages are passed on as they are.
        details.code = typeof data.code === 'string' ? data.code : null
        details.params = isRecord(data.params) ? data.params : {}
      } else if (Array.isArray(detail)) {
        // FastAPI validation errors: [{ loc, msg, type }, ...]
        const messages = detail.map((item) => (isRecord(item) ? item.msg : null)).filter((m) => typeof m === 'string')
        if (messages.length) {
          message = messages.join('; ')
          details.code = null
        }
      }
      if (isRecord(data.errors)) {
        for (const [field, text] of Object.entries(data.errors)) {
          if (typeof text === 'string') fields[field] = text
        }
      }
      if (isRecord(data.error_codes)) {
        for (const [field, problem] of Object.entries(data.error_codes)) {
          if (isRecord(problem) && typeof problem.code === 'string') {
            fieldCodes[field] = { code: problem.code, params: isRecord(problem.params) ? problem.params : {} }
          }
        }
      }
    }
  } catch {
    // Not JSON: keep the status line.
  }
  return new ApiError(response.status, message, fields, { ...details, fieldCodes })
}

async function json<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await send(path, method, body, signal)
  return (await response.json()) as T
}

/** `/api/models?connection_id=…` */
function on(connectionId: string, path: string): string {
  return `${path}?connection_id=${encodeURIComponent(connectionId)}`
}

function connectionPath(id: string, rest = ''): string {
  return `/api/connections/${encodeURIComponent(id)}${rest}`
}

/** A download event's JSON; ApiError 502 `pull_unreadable` when it isn't an object. */
function parsePullEvent(data: string): PullEvent {
  let event: unknown
  try {
    event = JSON.parse(data)
  } catch {
    event = undefined
  }
  if (!isRecord(event)) {
    throw new ApiError(502, 'Could not read the download progress LlamaBarn sent.', {}, { code: 'pull_unreadable' })
  }
  return event as PullEvent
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
  if (!response.body) {
    throw new ApiError(0, 'This browser cannot read streamed responses.', {}, { code: 'stream_unsupported' })
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '' // text not yet split into events, its line breaks all \n
  let carriageReturn = false // the last chunk ended in \r: maybe half of a \r\n
  let succeeded = false
  try {
    for (;;) {
      const { value, done } = await reader.read()
      // Server-sent event lines may end in \r\n, \n or \r alone (as a proxy may
      // rewrite them). A \r closing a chunk waits for the next one, which may
      // start with the \n of the same line break.
      let text: string = (carriageReturn ? '\r' : '') + (value ?? '')
      carriageReturn = !done && text.endsWith('\r')
      if (carriageReturn) text = text.slice(0, -1)
      buffer += text.replace(/\r\n?/g, '\n')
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
        const event = parsePullEvent(data)
        if (event.error) throw new ApiError(502, event.error, {}, { code: event.code, params: event.params })
        if (event.status === 'success') succeeded = true
        onEvent(event)
      }
      if (done) break
    }
  } catch (error) {
    // Stop reading: that closes the request, and the download in Ollama with it.
    reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
  if (!succeeded) {
    throw new ApiError(502, 'The download ended before Ollama confirmed it.', {}, { code: 'pull_incomplete' })
  }
}

export const api = {
  health: () => json<Health>('/api/health'),

  connections: () => json<{ connections: Connection[] }>('/api/connections'),
  createConnection: (input: ConnectionInput) => json<Connection>('/api/connections', 'POST', input),
  updateConnection: (id: string, input: ConnectionInput) => json<Connection>(connectionPath(id), 'PUT', input),
  deleteConnection: (id: string) => json<{ status: string; id: string }>(connectionPath(id), 'DELETE'),
  testConnection: (url: string, connection_id?: string) =>
    json<TestResult>('/api/connections/test', 'POST', { url, connection_id }),
  statuses: () => json<{ statuses: NodeStatus[] }>('/api/connections/status'),
  status: (id: string) => json<NodeStatus>(connectionPath(id, '/status')),
  // An empty JSON body: the API refuses anything a plain web form could send.
  wake: (id: string) => json<WakeResult>(connectionPath(id, '/wake'), 'POST', {}),
  /** A link that downloads every saved server as a JSON file. */
  exportUrl: '/api/connections/export',
  importConnections: (connections: unknown[]) =>
    json<ImportResult>('/api/connections/import', 'POST', { connections }),

  running: (connectionId: string) => json<RunningModels>(on(connectionId, '/api/ps')),
  unload: (connectionId: string, model: string) =>
    json<{ status: string }>(on(connectionId, '/api/unload'), 'POST', { model }),
  /** Can take minutes for a large model: the API waits for up to five. */
  load: (connectionId: string, model: string, keepAlive: KeepAlive) =>
    json<{ status: string }>(on(connectionId, '/api/load'), 'POST', { model, keep_alive: keepAlive }),
  models: (connectionId: string) => json<Models>(on(connectionId, '/api/models')),
  show: (connectionId: string, model: string) =>
    json<ModelDetails>(on(connectionId, '/api/models/show'), 'POST', { model }),
  tune: (connectionId: string, request: TuneRequest) =>
    json<{ status: string; model: string }>(on(connectionId, '/api/models/tune'), 'POST', request),
  remove: (connectionId: string, model: string) =>
    json<{ status: string }>(on(connectionId, '/api/models'), 'DELETE', { model }),
  /** Saves the model under another name too: instant, and no extra disk space. Replaces a model with that name. */
  copy: (connectionId: string, source: string, destination: string) =>
    json<{ status: string; model: string }>(on(connectionId, '/api/models/copy'), 'POST', { source, destination }),
  pull,

  /** The last benchmark of each model on the server. */
  benchmarks: (connectionId: string) => json<{ benchmarks: Benchmark[] }>(on(connectionId, '/api/benchmarks')),
  /** Loads the model if needed and has it write 64 tokens: can take a few minutes for a large one. */
  benchmark: (connectionId: string, model: string) =>
    json<Benchmark>(on(connectionId, '/api/models/benchmark'), 'POST', { model }),

  /** The presets people saved, in the order they were saved. The built-in ones are in lib/presets. */
  presets: () => json<{ presets: SavedPreset[] }>('/api/presets'),
  createPreset: (input: PresetInput) => json<SavedPreset>('/api/presets', 'POST', input),
  updatePreset: (id: string, input: PresetInput) =>
    json<SavedPreset>(`/api/presets/${encodeURIComponent(id)}`, 'PUT', input),
  deletePreset: (id: string) =>
    json<{ status: string; id: string }>(`/api/presets/${encodeURIComponent(id)}`, 'DELETE'),

  /** GGUF repositories on Hugging Face, most downloaded first. */
  searchHuggingFace: (query: string, signal?: AbortSignal) =>
    json<{ models: HuggingFaceModel[] }>(
      `/api/huggingface/search?q=${encodeURIComponent(query)}&limit=10`,
      'GET',
      undefined,
      signal,
    ),
  /** The GGUF quantizations of a repository, with the name to pull each one. */
  huggingFaceFiles: (repo: string, signal?: AbortSignal) =>
    json<HuggingFaceFiles>(`/api/huggingface/files?repo=${encodeURIComponent(repo)}`, 'GET', undefined, signal),
}
