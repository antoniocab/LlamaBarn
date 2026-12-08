import { useCallback, useEffect, useRef, useState } from 'react'
import { api, isAbort, type Connection } from './api'
import type { TextKey } from './i18n'

/** The server a download goes to. It stays the same if another server is chosen meanwhile. */
export type PullTarget = Pick<Connection, 'id' | 'name' | 'color'>

export type PullState =
  | { phase: 'idle' }
  | {
      phase: 'running'
      model: string
      connection: PullTarget
      /** Ollama's own status line: "pulling manifest", "pulling 6a0746a1ec1a", ... */
      status: string
      completed: number
      total: number
      /** Bytes per second over the last few seconds; null until measurable. */
      rate: number | null
    }
  | { phase: 'success'; model: string; connection: PullTarget }
  /** `error` is what the API said: put it into words with errorText(). */
  | { phase: 'error'; model: string; connection: PullTarget; error: unknown }
  | { phase: 'cancelled'; model: string; connection: PullTarget }

interface PullCallbacks {
  onSuccess: (model: string, connection: PullTarget) => void
  onError: (model: string, error: unknown, connection: PullTarget) => void
}

const RATE_WINDOW_MS = 3000
const RENDER_EVERY_MS = 120

/** One download at a time, with aggregated progress across the model's layers. */
export function usePull(callbacks: PullCallbacks) {
  const [state, setState] = useState<PullState>({ phase: 'idle' })
  const controller = useRef<AbortController | null>(null)
  const latest = useRef(callbacks)
  useEffect(() => {
    latest.current = callbacks
  })

  const start = useCallback(async (target: PullTarget, model: string) => {
    const connection: PullTarget = { id: target.id, name: target.name, color: target.color }
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort

    const layers = new Map<string, { total: number; completed: number }>()
    const samples: { time: number; bytes: number }[] = []
    let status = 'pulling manifest'
    let renderedStatus = ''
    let renderedAt = 0
    setState({ phase: 'running', model, connection, status, completed: 0, total: 0, rate: null })

    try {
      await api.pull(connection.id, model, abort.signal, (event) => {
        if (event.status) status = event.status
        if (event.digest && event.total) {
          layers.set(event.digest, { total: event.total, completed: event.completed ?? 0 })
        }
        let total = 0
        let completed = 0
        for (const layer of layers.values()) {
          total += layer.total
          completed += layer.completed
        }

        const now = performance.now()
        samples.push({ time: now, bytes: completed })
        while (samples.length > 2 && now - samples[0].time > RATE_WINDOW_MS) samples.shift()
        const elapsed = (now - samples[0].time) / 1000
        const rate = elapsed >= 0.5 ? Math.max(0, (completed - samples[0].bytes) / elapsed) : null

        // Ollama reports many times a second; re-render at a calmer pace,
        // but always when the status line changes.
        if (status === renderedStatus && now - renderedAt < RENDER_EVERY_MS) return
        renderedStatus = status
        renderedAt = now
        setState({ phase: 'running', model, connection, status, completed, total, rate })
      })
      setState({ phase: 'success', model, connection })
      latest.current.onSuccess(model, connection)
    } catch (error) {
      if (isAbort(error)) {
        setState({ phase: 'cancelled', model, connection })
      } else {
        setState({ phase: 'error', model, connection, error })
        latest.current.onError(model, error, connection)
      }
    } finally {
      if (controller.current === abort) controller.current = null
    }
  }, [])

  const cancel = useCallback(() => controller.current?.abort(), [])
  const reset = useCallback(() => setState((current) => (current.phase === 'running' ? current : { phase: 'idle' })), [])

  // Leaving the page would cancel the download: ask first.
  const running = state.phase === 'running'
  useEffect(() => {
    if (!running) return
    const guard = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [running])

  return { state, start, cancel, reset }
}

export function pullPercent(state: PullState): number | null {
  if (state.phase !== 'running' || state.total <= 0) return null
  return Math.min(100, (state.completed / state.total) * 100)
}

/** Ollama's status lines, as a translation key, or as they are when there is none. */
export function describePullStatus(status: string): { key: TextKey } | { text: string } {
  if (status === 'pulling manifest') return { key: 'pull.status.manifest' }
  if (status.startsWith('pulling ')) return { key: 'pull.status.downloading' }
  if (status.startsWith('verifying')) return { key: 'pull.status.verifying' }
  if (status === 'writing manifest') return { key: 'pull.status.saving' }
  if (status.startsWith('removing')) return { key: 'pull.status.cleaning' }
  if (status === 'success') return { key: 'pull.status.done' }
  return { text: status.charAt(0).toUpperCase() + status.slice(1) }
}
