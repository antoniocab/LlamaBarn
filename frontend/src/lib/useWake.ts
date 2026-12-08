import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type Connection, type WakeResult } from './api'

export const WAKE_CHECK_MS = 3000
export const WAKE_TIMEOUT_MS = 60_000

export type WakeState =
  | { phase: 'sending' }
  /** The packet went out; the server is checked every few seconds. */
  | { phase: 'waiting'; startedAt: number; sent: WakeResult }
  /** The packet could not be sent. */
  | { phase: 'failed'; message: string }
  /** Sent, but the server did not answer in time. */
  | { phase: 'timeout'; sent: WakeResult }

interface WakeOptions {
  /** Ask the server for its status now; resolves to whether it answered. */
  check: (id: string) => Promise<boolean>
  onOnline: (connection: Connection) => void
  onFailed: (connection: Connection, message: string) => void
}

/** Wake-on-LAN for any number of servers at once, each followed until it answers or time runs out. */
export function useWake({ check, onOnline, onFailed }: WakeOptions) {
  const [waking, setWaking] = useState<Readonly<Record<string, WakeState>>>({})
  const current = useRef(waking)
  const timers = useRef(new Map<string, number>())
  const latest = useRef({ check, onOnline, onFailed })
  useEffect(() => {
    latest.current = { check, onOnline, onFailed }
  })

  const update = useCallback((id: string, state: WakeState | null) => {
    const next = { ...current.current }
    if (state) next[id] = state
    else delete next[id]
    current.current = next
    setWaking(next)
  }, [])

  const stopTimer = useCallback((id: string) => {
    window.clearInterval(timers.current.get(id))
    timers.current.delete(id)
  }, [])

  /** Forget the wake-up, whatever its state. */
  const stop = useCallback(
    (id: string) => {
      stopTimer(id)
      if (current.current[id]) update(id, null)
    },
    [stopTimer, update],
  )

  /** The server answered: from the checks here, or from the regular status poll. */
  const finish = useCallback(
    (connection: Connection) => {
      if (!current.current[connection.id]) return
      stop(connection.id)
      latest.current.onOnline(connection)
    },
    [stop],
  )

  const wake = useCallback(
    async (connection: Connection) => {
      const { id } = connection
      stopTimer(id)
      update(id, { phase: 'sending' })
      let sent: WakeResult
      try {
        sent = await api.wake(id)
      } catch (error) {
        if (current.current[id]?.phase !== 'sending') return // stopped or answered meanwhile
        const message = error instanceof Error ? error.message : String(error)
        update(id, { phase: 'failed', message })
        latest.current.onFailed(connection, message)
        return
      }
      if (current.current[id]?.phase !== 'sending') return
      const startedAt = Date.now()
      update(id, { phase: 'waiting', startedAt, sent })
      let busy = false
      const timer = window.setInterval(async () => {
        if (busy) return
        busy = true
        try {
          const online = await latest.current.check(id)
          if (timers.current.get(id) !== timer) return // stopped meanwhile
          if (online) finish(connection)
          else if (Date.now() - startedAt >= WAKE_TIMEOUT_MS) {
            stopTimer(id)
            update(id, { phase: 'timeout', sent })
          }
        } finally {
          busy = false
        }
      }, WAKE_CHECK_MS)
      timers.current.set(id, timer)
    },
    [finish, stopTimer, update],
  )

  useEffect(() => {
    const all = timers.current
    return () => {
      for (const timer of all.values()) window.clearInterval(timer)
      all.clear()
    }
  }, [])

  return { waking, wake, stop, finish }
}
