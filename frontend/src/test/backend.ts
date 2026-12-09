import { vi } from 'vitest'
import type {
  Benchmark,
  Connection,
  ConnectionInput,
  HuggingFaceFiles,
  HuggingFaceModel,
  LocalModel,
  ModelDetails,
  NodeStatus,
  PresetInput,
  RunningModel,
  SavedPreset,
  SkippedConnection,
} from '../lib/api'
import { normalizeUrl, shortHost, toInput, validateConnection, type ConnectionValues } from '../lib/connections'
import { sameModel } from '../lib/format'
import { benchmark, huggingFaceFiles, huggingFaceModel, localModel, modelDetails, runningModel } from './data'

/** A download the app started, which stays open until it is cancelled. */
export interface Pull {
  connectionId: string
  model: string
  signal: AbortSignal | null
}

/** One request the app made. */
export interface Call {
  method: string
  path: string
  query: Record<string, string>
  body: unknown
}

/** An answer with a status other than 200. */
export interface Reply {
  status: number
  body: unknown
}

const replies = new WeakSet<object>()

export function reply(status: number, body: unknown): Reply {
  const answer = { status, body }
  replies.add(answer)
  return answer
}

type Handler = (call: Call, id: string) => unknown

interface Route {
  method: string
  pattern: RegExp
  handler: Handler
}

/** What one Ollama server has. */
export interface OllamaState {
  online: boolean
  models: LocalModel[]
  running: RunningModel[]
  details: Record<string, ModelDetails>
  /** The last benchmark of each model, as LlamaBarn keeps them. */
  benchmarks: Benchmark[]
}

/** What Hugging Face has: repositories to find, and the files of each. */
export interface HuggingFaceState {
  models: HuggingFaceModel[]
  files: Record<string, HuggingFaceFiles>
}

/**
 * Only what the API client reads, without streams: every answer settles in
 * microtasks, which keeps tests with fake timers predictable.
 */
function respond(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    body: null,
    json: async () => body,
  } as unknown as Response
}

function normalizeMac(mac: string | null): string | null {
  return mac ? mac.trim().toUpperCase().replaceAll('-', ':') : null
}

/** The version the app reports, as backend/app/__init__.py has it. */
export const APP_VERSION = '1.2.1'

/** Error answers as the API gives them: English, and a code with its values for translations. */
function problem(detail: string, code: string, params: Record<string, unknown> = {}) {
  return { detail, code, params }
}

const noSuchServer = (id: string) =>
  reply(404, problem(`No saved connection has the id ${id}.`, 'connection_not_found', { id }))

/** Ollama refuses connections on an offline server: the probe's failure, with its values. */
function refused(connection: Connection) {
  const where = shortHost(connection.url)
  const defaultPort = where.endsWith(':11434')
  return {
    error: `Connection refused by ${where}.`,
    hint:
      "Ollama isn't listening there. Start it, and if it runs on another machine set OLLAMA_HOST=0.0.0.0 there so it accepts connections from the network." +
      (defaultPort ? '' : " Ollama's default port is 11434."),
    code: 'refused',
    params: { where, port: 11434, default_port: defaultPort },
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** GB as an export file has them (numbers), as the form would show them. */
function gb(value: unknown): string {
  return typeof value === 'number' ? String(value) : text(value)
}

/**
 * The LlamaBarn API in memory, behind a stubbed `fetch`: saved servers, and
 * for each one an Ollama that is online (by default) with its models.
 * `on()` replaces the answer to one route.
 */
export function fakeBackend(saved: Connection[] = []) {
  const connections = saved.map((connection) => ({ ...connection }))
  const servers = new Map<string, OllamaState>()
  const calls: Call[] = []
  const pulls: Pull[] = []
  const routes: Route[] = []
  /** The presets saved in LlamaBarn (presets.json). */
  const presets: SavedPreset[] = []
  let created = 0
  const huggingFace: HuggingFaceState = {
    models: [
      huggingFaceModel('Qwen/Qwen3-8B-GGUF', { downloads: 883_249, likes: 426 }),
      huggingFaceModel('unsloth/Qwen3-8B-GGUF', { downloads: 225_320, likes: 165 }),
      huggingFaceModel('unsloth/gemma-3-4b-it-GGUF', { downloads: 120_500, likes: 98 }),
    ],
    files: { 'unsloth/Qwen3-8B-GGUF': huggingFaceFiles('unsloth/Qwen3-8B-GGUF') },
  }

  const server = (id: string): OllamaState => {
    let state = servers.get(id)
    if (!state) {
      state = { online: true, models: [], running: [], details: {}, benchmarks: [] }
      servers.set(id, state)
    }
    return state
  }
  const find = (id: string) => connections.find((connection) => connection.id === id)

  const status = (connection: Connection): NodeStatus => {
    if (server(connection.id).online) {
      return { id: connection.id, online: true, version: '0.13.2', error: null, hint: null, error_code: null, error_params: null }
    }
    const failure = refused(connection)
    return {
      id: connection.id,
      online: false,
      version: null,
      error: failure.error,
      hint: failure.hint,
      error_code: failure.code,
      error_params: failure.params,
    }
  }

  const fromInput = (input: ConnectionInput) => ({
    ...input,
    url: normalizeUrl(input.url),
    mac_address: normalizeMac(input.mac_address),
  })

  /** Later routes win, so a test can replace one answer. */
  const on = (method: string, path: string, handler: Handler) => {
    routes.unshift({ method, pattern: new RegExp(`^${path.replace(':id', '([^/]+)')}$`), handler })
  }

  /** A model request: it names a saved server that answers. */
  const forServer =
    (handler: (state: OllamaState, call: Call) => unknown): Handler =>
    (call) => {
      const id = call.query.connection_id
      if (!id) {
        return reply(
          400,
          problem('Choose an Ollama server: add ?connection_id=… to the request.', 'connection_required'),
        )
      }
      const connection = find(id)
      if (!connection) return noSuchServer(id)
      const state = server(id)
      if (!state.online) {
        const failure = refused(connection)
        return reply(
          502,
          problem(`Cannot reach ${connection.name}: ${failure.error}`, 'ollama_unreachable', {
            server: connection.name,
            reason: failure.code,
            ...failure.params,
          }),
        )
      }
      return handler(state, call)
    }
  const modelOf = (call: Call) => (call.body as { model: string }).model

  on('GET', '/api/health', () => ({
    status: 'ok',
    app_version: APP_VERSION,
    connections: connections.length,
    local_ollama_url: 'http://localhost:11434',
  }))
  on('GET', '/api/connections', () => ({ connections: [...connections] }))
  on('POST', '/api/connections', (call) => {
    const connection = { id: `new-${++created}`, ...fromInput(call.body as ConnectionInput) }
    connections.push(connection)
    return connection
  })
  on('PUT', '/api/connections/:id', (call, id) => {
    const index = connections.findIndex((connection) => connection.id === id)
    if (index === -1) return noSuchServer(id)
    connections[index] = { id, ...fromInput(call.body as ConnectionInput) }
    return connections[index]
  })
  on('DELETE', '/api/connections/:id', (_call, id) => {
    const index = connections.findIndex((connection) => connection.id === id)
    if (index === -1) return noSuchServer(id)
    connections.splice(index, 1)
    return { status: 'deleted', id }
  })
  on('POST', '/api/connections/test', (call) => ({
    ok: true,
    url: normalizeUrl((call.body as { url: string }).url),
    version: '0.13.2',
    error: null,
    hint: null,
    error_code: null,
    error_params: null,
  }))
  // The same checks as the API, with the browser's own: entries with a
  // problem, and servers already saved, are skipped.
  on('POST', '/api/connections/import', (call) => {
    const entries = (call.body as { connections: unknown[] }).connections
    const imported: Connection[] = []
    const skipped: SkippedConnection[] = []
    entries.forEach((entry, index) => {
      const record = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
      const values: ConnectionValues = {
        name: text(record.name),
        url: text(record.url),
        color: text(record.color),
        chat_url: text(record.chat_url),
        mac_address: text(record.mac_address),
        wol_broadcast: text(record.wol_broadcast),
        vram_gb: gb(record.vram_gb),
        ram_gb: gb(record.ram_gb),
      }
      const found = validateConnection(values, connections)
      const fields = Object.entries(found)
      if (fields.length > 0) {
        const duplicate = fields.some(([, problem]) => problem.code.endsWith('_duplicate'))
        skipped.push({
          index,
          name: typeof record.name === 'string' ? record.name : null,
          reason: duplicate ? 'duplicate' : 'invalid',
          errors: Object.fromEntries(fields.map(([field, problem]) => [field, problem.code])),
          error_codes: Object.fromEntries(
            fields.map(([field, problem]) => [field, { code: problem.code, params: problem.params ?? {} }]),
          ),
        })
        return
      }
      const connection = { id: `new-${++created}`, ...fromInput(toInput(values)) }
      connections.push(connection)
      imported.push(connection)
    })
    return { imported, skipped, connections: [...connections] }
  })
  on('GET', '/api/connections/status', () => ({ statuses: connections.map(status) }))
  on('GET', '/api/connections/:id/status', (_call, id) => {
    const connection = find(id)
    return connection ? status(connection) : noSuchServer(id)
  })
  on('POST', '/api/connections/:id/wake', (_call, id) => {
    const connection = find(id)
    if (!connection) return noSuchServer(id)
    if (!connection.mac_address) {
      return reply(
        400,
        problem(
          `${connection.name} has no MAC address. Add one to its connection to use Wake-on-LAN.`,
          'wake_no_mac',
          { server: connection.name },
        ),
      )
    }
    return {
      status: 'sent',
      mac_address: connection.mac_address,
      broadcast: connection.wol_broadcast ?? '255.255.255.255',
      port: 9,
    }
  })

  on(
    'GET',
    '/api/models',
    forServer((state) => ({
      models: state.models,
      total_size: state.models.reduce((sum, model) => sum + model.size, 0),
    })),
  )
  on(
    'GET',
    '/api/ps',
    forServer((state) => ({
      models: state.running,
      total_size: state.running.reduce((sum, model) => sum + model.size, 0),
      total_vram: state.running.reduce((sum, model) => sum + model.size_vram, 0),
    })),
  )
  on(
    'POST',
    '/api/models/show',
    forServer((state, call) => state.details[modelOf(call)] ?? modelDetails(modelOf(call))),
  )
  on(
    'POST',
    '/api/models/tune',
    forServer((state, call) => {
      const { model, name } = call.body as { model: string; name: string }
      const original = state.models.find((other) => other.name === model) ?? localModel(model)
      state.models = [...state.models.filter((other) => other.name !== name), { ...original, name }]
      state.benchmarks = state.benchmarks.filter((other) => !sameModel(other.model, name))
      return { status: 'success', model: name }
    }),
  )
  on(
    'DELETE',
    '/api/models',
    forServer((state, call) => {
      state.models = state.models.filter((model) => model.name !== modelOf(call))
      state.benchmarks = state.benchmarks.filter((other) => !sameModel(other.model, modelOf(call)))
      return { status: 'success' }
    }),
  )
  on(
    'POST',
    '/api/unload',
    forServer((state, call) => {
      state.running = state.running.filter((model) => model.name !== modelOf(call))
      return { status: 'success' }
    }),
  )
  on(
    'POST',
    '/api/load',
    forServer((state, call) => {
      const { model, keep_alive: keepAlive } = call.body as { model: string; keep_alive: string | number }
      if (!state.models.some((other) => other.name === model)) {
        return reply(404, { detail: `model '${model}' not found` })
      }
      // -1, as a number or a string: until it is unloaded.
      const forever = Number(keepAlive) === -1
      const loaded = runningModel(model, { keep_alive_forever: forever, expires_in: forever ? null : 300 })
      state.running = [...state.running.filter((other) => other.name !== model), loaded]
      return { status: 'loaded', model }
    }),
  )
  on(
    'GET',
    '/api/benchmarks',
    forServer((state) => ({ benchmarks: state.benchmarks })),
  )
  // Measuring loads the model, which then shows in memory.
  on(
    'POST',
    '/api/models/benchmark',
    forServer((state, call) => {
      const model = modelOf(call)
      if (!state.models.some((other) => other.name === model)) {
        return reply(404, { detail: `model '${model}' not found` })
      }
      const result = benchmark(model, { connection_id: call.query.connection_id })
      state.benchmarks = [...state.benchmarks.filter((other) => !sameModel(other.model, model)), result]
      if (!state.running.some((other) => other.name === model)) state.running = [...state.running, runningModel(model)]
      return result
    }),
  )

  // A copy is a new name for the same files: the model it replaces loses its benchmark.
  on(
    'POST',
    '/api/models/copy',
    forServer((state, call) => {
      const { source, destination } = call.body as { source: string; destination: string }
      if (sameModel(source, destination)) {
        return reply(
          422,
          problem(`${destination} is the model's own name. Choose another one for the copy.`, 'copy_same_name', {
            model: destination,
          }),
        )
      }
      const original = state.models.find((other) => other.name === source)
      if (!original) return reply(404, { detail: `model '${source}' not found` })
      const copy = { ...original, name: destination, modified_at: new Date().toISOString() }
      state.models = [copy, ...state.models.filter((other) => !sameModel(other.name, destination))]
      state.benchmarks = state.benchmarks.filter((other) => !sameModel(other.model, destination))
      return { status: 'copied', model: destination }
    }),
  )

  // Presets: names are unique, ignoring case, as the API checks them.
  const presetProblem = (input: PresetInput, id: string | null) => {
    const name = input.name.trim().split(/\s+/).join(' ')
    if (!name) {
      return reply(422, {
        ...problem('Check the highlighted fields.', 'invalid_preset'),
        errors: { name: 'Give the preset a name.' },
        error_codes: { name: { code: 'preset_name_required', params: {} } },
      })
    }
    const other = presets.find((preset) => preset.id !== id && preset.name.toLowerCase() === name.toLowerCase())
    if (other) {
      const message = `There's already a preset named “${other.name}”.`
      return reply(409, {
        ...problem(message, 'duplicate_preset'),
        errors: { name: message },
        error_codes: { name: { code: 'preset_name_duplicate', params: { name: other.name } } },
      })
    }
    return null
  }
  const toPreset = (id: string, input: PresetInput): SavedPreset => ({
    id,
    name: input.name.trim().split(/\s+/).join(' '),
    description: input.description?.trim() || null,
    parameters: { ...input.parameters },
    system: input.system?.trim() ? input.system : null,
  })
  const noSuchPreset = (id: string) =>
    reply(404, problem(`There is no preset with id ${id}.`, 'preset_not_found', { id }))
  on('GET', '/api/presets', () => ({ presets: [...presets] }))
  on('POST', '/api/presets', (call) => {
    const input = call.body as PresetInput
    const refused = presetProblem(input, null)
    if (refused) return refused
    const preset = toPreset(`preset-${++created}`, input)
    presets.push(preset)
    return preset
  })
  on('PUT', '/api/presets/:id', (call, id) => {
    const index = presets.findIndex((preset) => preset.id === id)
    if (index === -1) return noSuchPreset(id)
    const input = call.body as PresetInput
    const refused = presetProblem(input, id)
    if (refused) return refused
    presets[index] = toPreset(id, input)
    return presets[index]
  })
  on('DELETE', '/api/presets/:id', (_call, id) => {
    const index = presets.findIndex((preset) => preset.id === id)
    if (index === -1) return noSuchPreset(id)
    presets.splice(index, 1)
    return { status: 'deleted', id }
  })

  // Hugging Face, through LlamaBarn: repositories whose name has every word searched.
  on('GET', '/api/huggingface/search', (call) => {
    const words = (call.query.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const limit = Number(call.query.limit ?? 10)
    const found = huggingFace.models.filter((model) =>
      words.every((word) => model.repo_id.toLowerCase().includes(word)),
    )
    return { models: found.slice(0, limit) }
  })
  on('GET', '/api/huggingface/files', (call) => {
    const repo = call.query.repo ?? ''
    const files = huggingFace.files[repo]
    if (files) return files
    return reply(
      404,
      problem(`There's no public model ${repo} on Hugging Face.`, 'huggingface_not_found', { repo }),
    )
  })

  /**
   * A download as the API streams it: Ollama reads the manifest, then nothing
   * more arrives until the app cancels it, as a real fetch does on abort.
   */
  const pullStream = (call: Call, signal: AbortSignal | null): Response => {
    const pull = { connectionId: call.query.connection_id, model: (call.body as { model: string }).model, signal }
    pulls.push(pull)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"status":"pulling manifest"}\n\n'))
        signal?.addEventListener('abort', () =>
          controller.error(new DOMException('The operation was aborted.', 'AbortError')),
        )
      },
    })
    return { ok: true, status: 200, statusText: '', body, json: async () => ({}) } as unknown as Response
  }

  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input), 'http://llamabarn.test')
    const method = (init.method ?? 'GET').toUpperCase()
    const call: Call = {
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    if (method === 'POST' && call.path === '/api/models/pull' && find(call.query.connection_id ?? '')) {
      return pullStream(call, init.signal ?? null)
    }
    for (const route of routes) {
      const match = route.method === method ? route.pattern.exec(call.path) : null
      if (!match) continue
      const answer = await route.handler(call, decodeURIComponent(match[1] ?? ''))
      if (typeof answer === 'object' && answer !== null && replies.has(answer)) {
        const { status: code, body } = answer as Reply
        return respond(code, body)
      }
      return respond(200, answer)
    }
    return respond(404, { detail: `No fake for ${method} ${call.path}` })
  })
  vi.stubGlobal('fetch', fetch)

  return {
    /** The saved servers, as the API has them now. */
    connections,
    calls,
    /** Downloads started, each with the signal that cancels it. */
    pulls,
    fetch,
    on,
    /** Set what one Ollama server has, or check it. */
    server: (id: string, changes: Partial<OllamaState> = {}) => Object.assign(server(id), changes),
    /** What the Hugging Face search finds. */
    huggingFace,
    /** The presets saved in LlamaBarn: change it to start with some. */
    presets,
    /** How many times the app asked for `METHOD /path` (query left out). */
    count: (method: string, path: string) =>
      calls.filter((call) => call.method === method && call.path === path).length,
    /** `METHOD /path` of every request so far, in order. */
    requests: () => calls.map((call) => `${call.method} ${call.path}`),
  }
}

export type FakeBackend = ReturnType<typeof fakeBackend>
