import { vi } from 'vitest'
import type { Connection, ConnectionInput, LocalModel, ModelDetails, NodeStatus, RunningModel } from '../lib/api'
import { normalizeUrl, shortHost } from '../lib/connections'
import { localModel, modelDetails } from './data'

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

const NO_SUCH_SERVER = { detail: 'There’s no saved Ollama server with that id.' }

/**
 * The LlamaBarn API in memory, behind a stubbed `fetch`: saved servers, and
 * for each one an Ollama that is online (by default) with its models.
 * `on()` replaces the answer to one route.
 */
export function fakeBackend(saved: Connection[] = []) {
  const connections = saved.map((connection) => ({ ...connection }))
  const servers = new Map<string, OllamaState>()
  const calls: Call[] = []
  const routes: Route[] = []
  let created = 0

  const server = (id: string): OllamaState => {
    let state = servers.get(id)
    if (!state) {
      state = { online: true, models: [], running: [], details: {} }
      servers.set(id, state)
    }
    return state
  }
  const find = (id: string) => connections.find((connection) => connection.id === id)

  const status = (connection: Connection): NodeStatus =>
    server(connection.id).online
      ? { id: connection.id, online: true, version: '0.13.2', error: null, hint: null }
      : {
          id: connection.id,
          online: false,
          version: null,
          error: `Connection refused by ${shortHost(connection.url)}.`,
          hint: "Ollama isn't listening there. Start it, and if it runs on another machine set OLLAMA_HOST=0.0.0.0 there.",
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
      if (!id) return reply(400, { detail: 'Choose an Ollama server: connection_id is required.' })
      const connection = find(id)
      if (!connection) return reply(404, NO_SUCH_SERVER)
      const state = server(id)
      if (!state.online) return reply(502, { detail: `Cannot reach Ollama at ${shortHost(connection.url)}.` })
      return handler(state, call)
    }
  const modelOf = (call: Call) => (call.body as { model: string }).model

  on('GET', '/api/health', () => ({
    status: 'ok',
    app_version: '1.1.0',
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
    if (index === -1) return reply(404, NO_SUCH_SERVER)
    connections[index] = { id, ...fromInput(call.body as ConnectionInput) }
    return connections[index]
  })
  on('DELETE', '/api/connections/:id', (_call, id) => {
    const index = connections.findIndex((connection) => connection.id === id)
    if (index === -1) return reply(404, NO_SUCH_SERVER)
    connections.splice(index, 1)
    return { status: 'deleted', id }
  })
  on('POST', '/api/connections/test', (call) => ({
    ok: true,
    url: normalizeUrl((call.body as { url: string }).url),
    version: '0.13.2',
    error: null,
    hint: null,
  }))
  on('GET', '/api/connections/status', () => ({ statuses: connections.map(status) }))
  on('GET', '/api/connections/:id/status', (_call, id) => {
    const connection = find(id)
    return connection ? status(connection) : reply(404, NO_SUCH_SERVER)
  })
  on('POST', '/api/connections/:id/wake', (_call, id) => {
    const connection = find(id)
    if (!connection) return reply(404, NO_SUCH_SERVER)
    if (!connection.mac_address) return reply(400, { detail: 'Add the machine’s MAC address to this connection first.' })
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
      return { status: 'success', model: name }
    }),
  )
  on(
    'DELETE',
    '/api/models',
    forServer((state, call) => {
      state.models = state.models.filter((model) => model.name !== modelOf(call))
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
    fetch,
    on,
    /** Set what one Ollama server has, or check it. */
    server: (id: string, changes: Partial<OllamaState> = {}) => Object.assign(server(id), changes),
    /** How many times the app asked for `METHOD /path` (query left out). */
    count: (method: string, path: string) =>
      calls.filter((call) => call.method === method && call.path === path).length,
    /** `METHOD /path` of every request so far, in order. */
    requests: () => calls.map((call) => `${call.method} ${call.path}`),
  }
}

export type FakeBackend = ReturnType<typeof fakeBackend>
