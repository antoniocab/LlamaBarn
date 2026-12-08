import { useEffect, useId, useState } from 'react'
import type { Connection, NodeStatus } from '../lib/api'
import { shortHost } from '../lib/connections'
import { WAKE_CHECK_MS, WAKE_TIMEOUT_MS, type WakeState } from '../lib/useWake'
import { AlertIcon, PencilIcon, PowerIcon, RefreshIcon } from './icons'
import { ColorDot } from './NodeIdentity'
import { buttonClass } from './ui'

interface NodeOfflineProps {
  connection: Connection
  status: NodeStatus
  wake: WakeState | undefined
  /** Check the server again now. */
  onRetry: () => Promise<void>
  onWake: () => void
  onStopWaking: () => void
  onEdit: () => void
}

function useSecondsSince(start: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (start === null) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [start])
  return start === null ? 0 : Math.max(0, Math.floor((now - start) / 1000))
}

/** In place of the models while a server doesn't answer: why, and how to bring it back. */
export function NodeOffline({ connection, status, wake, onRetry, onWake, onStopWaking, onEdit }: NodeOfflineProps) {
  const titleId = useId()
  const [checking, setChecking] = useState(false)
  const [stillOffline, setStillOffline] = useState(false)
  const waiting = wake?.phase === 'waiting' ? wake : null
  const seconds = useSecondsSince(waiting?.startedAt ?? null)
  const limit = WAKE_TIMEOUT_MS / 1000
  const canWake = Boolean(connection.mac_address)
  const busy = wake?.phase === 'sending' || waiting !== null

  const retry = async () => {
    setChecking(true)
    setStillOffline(false)
    try {
      await onRetry()
    } finally {
      setChecking(false)
      // Still here once the check is done: the server didn't answer.
      setStillOffline(true)
    }
  }

  let title = `${connection.name} is offline`
  if (wake?.phase === 'sending' || waiting) title = `Waking up ${connection.name}…`
  else if (wake?.phase === 'timeout') title = `${connection.name} didn’t wake up`

  return (
    <section aria-labelledby={titleId} className="pt-10">
      <div className="max-w-3xl rounded-2xl border border-rail bg-stall p-6 sm:p-8">
        <p className="flex items-center gap-2 text-sm text-hay">
          <ColorDot color={connection.color} />
          <span className="font-mono">{shortHost(connection.url)}</span>
        </p>
        <h2 id={titleId} tabIndex={-1} className="mt-2 text-xl font-semibold text-ink focus:outline-none">
          {title}
        </h2>

        {wake?.phase === 'sending' ? (
          <p className="mt-2 text-hay">Sending the Wake-on-LAN packet…</p>
        ) : waiting ? (
          <div className="mt-2">
            <p className="text-hay">
              Sent a Wake-on-LAN packet to <span className="font-mono text-ink">{waiting.sent.mac_address}</span>.
              Checking every {WAKE_CHECK_MS / 1000} seconds; most machines need 20 to 60 seconds to start.
            </p>
            <progress className="bar mt-4 max-w-md" max={limit} value={Math.min(seconds, limit)} aria-label="Time waited" />
            <p className="mt-1.5 font-mono text-xs text-hay">
              {Math.min(seconds, limit)} s of {limit} s
            </p>
          </div>
        ) : wake?.phase === 'timeout' ? (
          <div className="mt-2 space-y-1.5 text-hay">
            <p>
              No answer from <span className="font-mono text-ink">{shortHost(connection.url)}</span> within {limit}{' '}
              seconds.
            </p>
            <p className="text-sm">
              It may still be starting: check again in a moment. If it never wakes, check that Wake-on-LAN is enabled
              in its firmware and network settings, and that LlamaBarn sends from the same network (in Docker, with{' '}
              <span className="font-mono">network_mode: host</span>).
            </p>
          </div>
        ) : (
          <div className="mt-2 space-y-1.5">
            {status.error && <p className="text-ink [overflow-wrap:anywhere]">{status.error}</p>}
            {status.hint && <p className="text-sm text-hay">{status.hint}</p>}
          </div>
        )}

        {wake?.phase === 'failed' && (
          <p role="alert" className="mt-4 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            <span>Couldn’t send the Wake-on-LAN packet: {wake.message}</span>
          </p>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-2">
          {waiting ? (
            <button type="button" className={buttonClass.secondary} onClick={onStopWaking}>
              Stop waiting
            </button>
          ) : (
            <>
              {canWake && (
                <button type="button" className={buttonClass.primary} onClick={onWake} disabled={busy}>
                  <PowerIcon />
                  {wake?.phase === 'timeout' || wake?.phase === 'failed' ? 'Wake again' : 'Wake Server'}
                </button>
              )}
              <button
                type="button"
                className={canWake ? buttonClass.secondary : buttonClass.primary}
                onClick={retry}
                disabled={checking || busy}
              >
                <RefreshIcon className={checking ? 'motion-safe:animate-spin' : undefined} />
                {checking ? 'Checking…' : 'Retry'}
              </button>
            </>
          )}
          <button type="button" className={buttonClass.quiet} onClick={onEdit}>
            <PencilIcon />
            Edit connection
          </button>
        </div>

        {!canWake && !busy && (
          <p className="mt-4 text-xs text-hay">
            Add the machine’s MAC address to this connection to switch it on from here with Wake-on-LAN.
          </p>
        )}
        <p role="status" className="sr-only">
          {stillOffline && !checking ? `${connection.name} is still offline.` : ''}
        </p>
      </div>
    </section>
  )
}
