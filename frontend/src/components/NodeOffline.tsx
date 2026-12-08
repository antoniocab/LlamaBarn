import { useEffect, useId, useState } from 'react'
import type { Connection, NodeStatus } from '../lib/api'
import { shortHost } from '../lib/connections'
import { describeFailure, errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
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
  const { t, rich } = useI18n()
  const { expert } = useExpertMode()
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

  const server = connection.name
  const host = <span className="font-mono text-ink">{shortHost(connection.url)}</span>
  let title = t('offline.title', { server })
  if (wake?.phase === 'sending' || waiting) title = t('offline.waking_title', { server })
  else if (wake?.phase === 'timeout') title = t('offline.timeout_title', { server })
  const failure = describeFailure(status, t)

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
          <p className="mt-2 text-hay">{t('offline.sending')}</p>
        ) : waiting ? (
          <div className="mt-2">
            <p className="text-hay">
              {rich('offline.sent', {
                mac: <span className="font-mono text-ink">{waiting.sent.mac_address}</span>,
                seconds: WAKE_CHECK_MS / 1000,
              })}
            </p>
            <progress
              className="bar mt-4 max-w-md"
              max={limit}
              value={Math.min(seconds, limit)}
              aria-label={t('offline.waited')}
            />
            <p className="mt-1.5 font-mono text-xs text-hay">
              {t('offline.waited_value', { seconds: Math.min(seconds, limit), limit })}
            </p>
          </div>
        ) : wake?.phase === 'timeout' ? (
          <div className="mt-2 space-y-1.5 text-hay">
            <p>{rich('offline.no_answer', { where: host, seconds: limit })}</p>
            <p className="text-sm">
              {rich('offline.no_answer_help', { mode: <span className="font-mono">network_mode: host</span> })}
            </p>
          </div>
        ) : (
          <div className="mt-2 space-y-1.5">
            {failure.error && <p className="text-ink [overflow-wrap:anywhere]">{failure.error}</p>}
            {failure.hint && <p className="text-sm text-hay">{failure.hint}</p>}
          </div>
        )}

        {wake?.phase === 'failed' && (
          <p role="alert" className="mt-4 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            <span>{t('offline.wake_failed', { error: errorText(wake.error, t) })}</span>
          </p>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-2">
          {waiting ? (
            <button type="button" className={buttonClass.secondary} onClick={onStopWaking}>
              {t('offline.stop')}
            </button>
          ) : (
            <>
              {canWake && (
                <button type="button" className={buttonClass.primary} onClick={onWake} disabled={busy}>
                  <PowerIcon />
                  {wake?.phase === 'timeout' || wake?.phase === 'failed' ? t('offline.wake_again') : t('offline.wake')}
                </button>
              )}
              <button
                type="button"
                className={canWake ? buttonClass.secondary : buttonClass.primary}
                onClick={retry}
                disabled={checking || busy}
              >
                <RefreshIcon className={checking ? 'motion-safe:animate-spin' : undefined} />
                {checking ? t('offline.checking') : t('offline.retry')}
              </button>
            </>
          )}
          <button type="button" className={buttonClass.quiet} onClick={onEdit}>
            <PencilIcon />
            {t('offline.edit')}
          </button>
        </div>

        {!canWake && !busy && !expert && <p className="mt-4 text-xs text-hay">{t('offline.add_mac')}</p>}
        <p role="status" className="sr-only">
          {stillOffline && !checking ? t('offline.still_offline', { server }) : ''}
        </p>
      </div>
    </section>
  )
}
