import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, type PullEvent } from './api'
import { errorText } from './errors'
import { createI18n } from './i18n'

/**
 * Answer the next request with a download whose progress arrives in these
 * chunks, split wherever the network splits them. Returns a spy on the stream
 * being cancelled.
 */
function answerPull(chunks: string[]) {
  const encoder = new TextEncoder()
  const cancel = vi.fn()
  let next = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < chunks.length) controller.enqueue(encoder.encode(chunks[next++]))
      else controller.close()
    },
    cancel,
  })
  const response = { ok: true, status: 200, statusText: '', body, json: async () => ({}) } as unknown as Response
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response),
  )
  return cancel
}

/** The events of a download that arrives in these chunks. */
async function pull(chunks: string[]): Promise<PullEvent[]> {
  answerPull(chunks)
  const events: PullEvent[] = []
  await api.pull('gpu', 'qwen3:8b', new AbortController().signal, (event) => events.push(event))
  return events
}

const MANIFEST = '{"status":"pulling manifest"}'
const SUCCESS = '{"status":"success"}'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the progress of a download', () => {
  it('is read from events that end their lines in \\n', async () => {
    const events = await pull([`data: ${MANIFEST}\n\n`, `: keep-alive\n\ndata: ${SUCCESS}\n\n`])
    expect(events.map((event) => event.status)).toEqual(['pulling manifest', 'success'])
  })

  it('is read the same when the lines end in \\r\\n', async () => {
    const events = await pull([`data: ${MANIFEST}\r\n\r\n: keep-alive\r\n\r\n`, `data: ${SUCCESS}\r\n\r\n`])
    expect(events.map((event) => event.status)).toEqual(['pulling manifest', 'success'])
  })

  it('is read the same when a \\r\\n is split between two chunks', async () => {
    const events = await pull([`data: ${MANIFEST}\r`, '\n\r', `\ndata: ${SUCCESS}\r\n\r`, '\n'])
    expect(events.map((event) => event.status)).toEqual(['pulling manifest', 'success'])
  })

  it('is read the same when the lines end in \\r alone, the last one too', async () => {
    const events = await pull([`data: ${MANIFEST}\r\r`, `data: ${SUCCESS}\r\r`])
    expect(events.map((event) => event.status)).toEqual(['pulling manifest', 'success'])
  })

  it('takes an event over several data lines as one', async () => {
    const events = await pull([
      'data: {"status":"pulling a1b2c3",\r\ndata: "digest":"sha256:a1b2c3",\r\n',
      'data: "total":100,"completed":40}\r\n\r\n',
      `data: ${SUCCESS}\r\n\r\n`,
    ])
    expect(events[0]).toEqual({ status: 'pulling a1b2c3', digest: 'sha256:a1b2c3', total: 100, completed: 40 })
    expect(events).toHaveLength(2)
  })

  it('fails as incomplete when the stream ends before Ollama confirms it', async () => {
    // The last event has no blank line after it: it isn't complete.
    await expect(pull([`data: ${MANIFEST}\r\n\r\n`, `data: ${SUCCESS}\r\n`])).rejects.toMatchObject({
      code: 'pull_incomplete',
    })
  })

  it.each([
    ['isn’t JSON', 'data: {"status": pulling manifest}\n\n'],
    ['isn’t an object', 'data: null\n\n'],
  ])('fails with a 502 of its own when an event %s, and stops the download', async (_, unreadable) => {
    const cancel = answerPull([`data: ${MANIFEST}\n\n`, unreadable, `data: ${SUCCESS}\n\n`])
    const events: PullEvent[] = []
    const error: unknown = await api
      .pull('gpu', 'qwen3:8b', new AbortController().signal, (event) => events.push(event))
      .catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 502, code: 'pull_unreadable' })
    expect(events.map((event) => event.status)).toEqual(['pulling manifest'])
    // Closing the stream closes the request, which stops the download in Ollama.
    await vi.waitFor(() => expect(cancel).toHaveBeenCalled())
    expect(errorText(error, createI18n('en').t)).toBe('The LlamaBarn server sent a download update that cannot be read.')
    expect(errorText(error, createI18n('es').t)).toBe(
      'El servidor de LlamaBarn ha enviado una actualización de la descarga que no se puede leer.',
    )
  })
})
