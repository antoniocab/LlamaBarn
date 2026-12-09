import { useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type Ref } from 'react'
import { api, type Connection, type Models, type NodeStatus, type RunningModels } from '../lib/api'
import { colorHex, shortHost } from '../lib/connections'
import { describeFailure, errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { usePolling } from '../lib/usePolling'
import type { WakeState } from '../lib/useWake'
import { MemoryAmount } from './ActiveMemoryBar'
import { AlertIcon, ArrowRightIcon, EjectIcon, PowerIcon, RefreshIcon } from './icons'
import { ColorDot, nodeHealth, StatusBadge } from './NodeIdentity'
import { useToast } from './Toasts'
import { buttonClass } from './ui'

/** What is in memory and on disk is read again this often, for every server that answers. */
export const FLEET_POLL_MS = 10_000
/** Ollama answers an unload before the memory is free: look again after this. */
const UNLOAD_RECHECK_MS = 1500

export interface FleetViewHandle {
  /** Read every server that answers again. */
  refresh: () => Promise<void>
}

interface ServerData {
  running: RunningModels | null
  models: Models | null
  error: unknown
}

interface FleetViewProps {
  ref?: Ref<FleetViewHandle>
  connections: Connection[]
  statuses: Readonly<Record<string, NodeStatus>>
  waking: Readonly<Record<string, WakeState>>
  /** Show the full view of one server. */
  onOpen: (id: string) => void
  /** Check one server again now; resolves to whether it answered. */
  onRetry: (id: string) => Promise<boolean>
  onWake: (connection: Connection) => void
  onStopWaking: (id: string) => void
}

/** Every saved server at a glance: what each has in memory and on disk, or why it doesn't answer. */
export function FleetView({ ref, connections, statuses, waking, onOpen, onRetry, onWake, onStopWaking }: FleetViewProps) {
  const notify = useToast()
  const { t } = useI18n()
  const { expert } = useExpertMode()
  const [data, setData] = useState<Readonly<Record<string, ServerData>>>({})
  const [unloading, setUnloading] = useState<ReadonlySet<string>>(() => new Set())

  // Only the latest request for a server may update its card.
  const rounds = useRef(new Map<string, number>())
  const latest = useRef({ connections, statuses })
  useEffect(() => {
    latest.current = { connections, statuses }
  })

  const load = useCallback(async (id: string) => {
    const round = (rounds.current.get(id) ?? 0) + 1
    rounds.current.set(id, round)
    let next: (previous: ServerData | undefined) => ServerData
    try {
      const [running, models] = await Promise.all([api.running(id), api.models(id)])
      next = () => ({ running, models, error: null })
    } catch (error) {
      // A read that fails (a timeout, say) keeps what the card shows; the
      // error shows only when there is nothing to show.
      next = (previous) => ({ running: previous?.running ?? null, models: previous?.models ?? null, error })
    }
    if (rounds.current.get(id) !== round) return
    setData((all) => ({ ...all, [id]: next(all[id]) }))
  }, [])

  const loadAll = useCallback(async () => {
    const { connections: list, statuses: known } = latest.current
    await Promise.all(list.filter((connection) => known[connection.id]?.online).map((connection) => load(connection.id)))
  }, [load])
  usePolling(loadAll, FLEET_POLL_MS)

  // A server that comes online (at first, after a retry, once woken) is read at once.
  const online = connections
    .filter((connection) => statuses[connection.id]?.online)
    .map((connection) => connection.id)
    .join(' ')
  // The first time, polling reads them all.
  const seen = useRef<ReadonlySet<string> | null>(null)
  useEffect(() => {
    const ids = new Set(online ? online.split(' ') : [])
    const before = seen.current
    seen.current = ids
    if (!before) return
    for (const id of ids) {
      if (!before.has(id)) void load(id)
    }
  }, [online, load])

  useImperativeHandle(ref, () => ({ refresh: loadAll }), [loadAll])

  // Checks after an unload that are still to come. They are cancelled when the
  // view goes, and none is set after that: an unload can finish later.
  const rechecks = useRef<Set<number> | null>(null)
  useEffect(() => {
    const pending = new Set<number>()
    rechecks.current = pending
    return () => {
      rechecks.current = null
      pending.forEach((timer) => window.clearTimeout(timer))
    }
  }, [])
  /** Ollama answers an unload before the memory is free: read the server again in a moment. */
  const recheck = (id: string) => {
    const pending = rechecks.current
    if (!pending) return
    const timer = window.setTimeout(() => {
      pending.delete(timer)
      void load(id)
    }, UNLOAD_RECHECK_MS)
    pending.add(timer)
  }

  const unload = async (connection: Connection, model: string) => {
    const key = `${connection.id}\n${model}`
    setUnloading((all) => new Set(all).add(key))
    try {
      await api.unload(connection.id, model)
      notify('success', t('toast.unloaded_from', { model, server: connection.name }))
      await load(connection.id)
      recheck(connection.id)
    } catch (error) {
      notify('error', t('toast.unload_failed', { model, error: errorText(error, t) }))
    } finally {
      setUnloading((all) => {
        const next = new Set(all)
        next.delete(key)
        return next
      })
    }
  }

  const count = connections.length
  const answering = connections.filter((connection) => statuses[connection.id]?.online).length
  return (
    <section aria-labelledby="fleet-title" className="pt-8">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 id="fleet-title" tabIndex={-1} className="text-base font-semibold text-ink focus:outline-none">
          {t('fleet.title')}
        </h2>
        <p className="text-sm text-hay">{t('fleet.summary', { count, online: answering })}</p>
      </div>
      {!expert && <p className="mt-1 text-sm text-hay">{t('fleet.intro')}</p>}

      <ul
        aria-label={t('fleet.list')}
        className="mt-4 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,21rem),1fr))]"
      >
        {connections.map((connection) => (
          <ServerCard
            key={connection.id}
            connection={connection}
            status={statuses[connection.id]}
            wake={waking[connection.id]}
            data={data[connection.id]}
            unloading={unloading}
            onOpen={() => onOpen(connection.id)}
            onRetry={() => onRetry(connection.id)}
            onWake={() => onWake(connection)}
            onStopWaking={() => onStopWaking(connection.id)}
            onUnload={(model) => void unload(connection, model)}
          />
        ))}
      </ul>
    </section>
  )
}

interface ServerCardProps {
  connection: Connection
  status: NodeStatus | undefined
  wake: WakeState | undefined
  data: ServerData | undefined
  /** `id\nmodel` of the models being unloaded. */
  unloading: ReadonlySet<string>
  onOpen: () => void
  onRetry: () => Promise<boolean>
  onWake: () => void
  onStopWaking: () => void
  onUnload: (model: string) => void
}

function ServerCard({
  connection,
  status,
  wake,
  data,
  unloading,
  onOpen,
  onRetry,
  onWake,
  onStopWaking,
  onUnload,
}: ServerCardProps) {
  const { t } = useI18n()
  const health = nodeHealth(status, wake)
  const titleId = `fleet-${connection.id}`
  return (
    <li
      aria-labelledby={titleId}
      className="flex flex-col overflow-hidden rounded-xl border border-rail bg-stall"
      style={{ '--node': colorHex(connection.color) } as CSSProperties}
    >
      {/* The server's color, as along the top of its own page. */}
      <div aria-hidden="true" className="h-1 bg-(--node)" />
      <div className="flex flex-1 flex-col gap-4 p-4">
        <div className="flex items-start gap-3">
          <ColorDot color={connection.color} size={12} />
          <div className="-mt-1 min-w-0 flex-1">
            <h3 id={titleId} className="font-medium [overflow-wrap:anywhere] text-ink">
              {connection.name}
            </h3>
            <p className="font-mono text-xs [overflow-wrap:anywhere] text-hay">{shortHost(connection.url)}</p>
          </div>
          <StatusBadge health={health} />
        </div>

        {health === 'online' && status ? (
          <OnlineDetails connection={connection} status={status} data={data} unloading={unloading} onUnload={onUnload} />
        ) : health === 'checking' ? (
          <div className="h-16 animate-pulse rounded-lg bg-stall-raised" aria-hidden="true" />
        ) : (
          <OfflineDetails
            connection={connection}
            status={status}
            wake={wake}
            onRetry={onRetry}
            onWake={onWake}
            onStopWaking={onStopWaking}
          />
        )}

        <div className="mt-auto flex justify-end border-t border-rail pt-3">
          <button
            type="button"
            className={buttonClass.secondary}
            onClick={onOpen}
            aria-label={t('fleet.open_label', { server: connection.name })}
          >
            {t('fleet.open')}
            <ArrowRightIcon size={15} />
          </button>
        </div>
      </div>
    </li>
  )
}

interface OnlineDetailsProps {
  connection: Connection
  status: NodeStatus
  data: ServerData | undefined
  unloading: ReadonlySet<string>
  onUnload: (model: string) => void
}

function OnlineDetails({ connection, status, data, unloading, onUnload }: OnlineDetailsProps) {
  const { t, format } = useI18n()
  return (
    <div className="space-y-3">
      {status.version && <p className="text-xs text-hay">{t('fleet.version', { version: status.version })}</p>}
      {!data ? (
        <div className="space-y-2" aria-busy="true">
          <div className="h-10 animate-pulse rounded-lg bg-stall-raised" />
          <p className="sr-only">{t('fleet.loading', { server: connection.name })}</p>
        </div>
      ) : data.error !== null && !data.running ? (
        <p className="flex gap-1.5 text-sm text-[#ffc2c8]">
          <AlertIcon size={15} className="mt-0.5 shrink-0" />
          <span className="[overflow-wrap:anywhere]">
            {t('fleet.error', { server: connection.name, error: errorText(data.error, t) })}
          </span>
        </p>
      ) : (
        <>
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <h4 className="text-xs font-medium text-hay">{t('memory.title')}</h4>
              {data.running && data.running.models.length > 0 && (
                <Capacity connection={connection} running={data.running} />
              )}
            </div>
            {data.running && data.running.models.length > 0 ? (
              <ul className="mt-1.5 space-y-2">
                {data.running.models.map((model) => {
                  const gpuShare = model.size ? (model.size_vram / model.size) * 100 : 0
                  const busy = unloading.has(`${connection.id}\n${model.name}`)
                  return (
                    <li key={model.name} className="rounded-lg bg-stall-raised/60 px-2.5 py-2">
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-ink" title={model.name}>
                          {model.name}
                        </span>
                        <button
                          type="button"
                          className={`${buttonClass.compact} px-2 py-1`}
                          onClick={() => onUnload(model.name)}
                          disabled={busy}
                          aria-label={t('fleet.unload_label', { model: model.name, server: connection.name })}
                        >
                          <EjectIcon size={12} />
                          {busy ? t('memory.unloading') : t('memory.unload')}
                        </button>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <div
                          role="img"
                          aria-label={t('memory.split', {
                            gpu: format.bytes(model.size_vram),
                            ram: format.bytes(model.size_ram),
                          })}
                          className="flex h-1.5 flex-1 overflow-hidden rounded-[3px] bg-steel"
                        >
                          <div className="bg-ember" style={{ width: `${gpuShare}%` }} />
                        </div>
                        <span className="shrink-0 font-mono text-[0.6875rem] text-hay">
                          {t('memory.gpu')} {format.percent(Math.round(gpuShare) / 100)}
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-hay">{t('memory.empty')}</p>
            )}
          </div>
          {data.models && (
            <p className="flex flex-wrap gap-x-2 text-sm text-hay">
              <span className="text-ink">{t('fleet.models', { count: data.models.models.length })}</span>
              <span aria-hidden="true">·</span>
              <span>{t('fleet.disk', { size: format.bytes(data.models.total_size) })}</span>
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** The memory in use against what the server has, for each of VRAM and RAM that is set. */
function Capacity({ connection, running }: { connection: Connection; running: RunningModels }) {
  const { t } = useI18n()
  const { vram_gb: vram, ram_gb: ram } = connection
  if (!vram && !ram) return null
  return (
    <dl className="flex flex-wrap gap-x-3 text-[0.6875rem]">
      {vram ? (
        <div className="flex gap-1">
          <dt className="text-hay">{t('memory.gpu')}</dt>
          <dd className="font-mono text-ink">
            <MemoryAmount bytes={running.total_vram} capacityGb={vram} />
          </dd>
        </div>
      ) : null}
      {ram ? (
        <div className="flex gap-1">
          <dt className="text-hay">{t('memory.ram')}</dt>
          <dd className="font-mono text-ink">
            <MemoryAmount bytes={Math.max(0, running.total_size - running.total_vram)} capacityGb={ram} />
          </dd>
        </div>
      ) : null}
    </dl>
  )
}

interface OfflineDetailsProps {
  connection: Connection
  status: NodeStatus | undefined
  wake: WakeState | undefined
  onRetry: () => Promise<boolean>
  onWake: () => void
  onStopWaking: () => void
}

function OfflineDetails({ connection, status, wake, onRetry, onWake, onStopWaking }: OfflineDetailsProps) {
  const { t } = useI18n()
  const [checking, setChecking] = useState(false)
  const [stillOffline, setStillOffline] = useState(false)
  const waiting = wake?.phase === 'sending' || wake?.phase === 'waiting'
  const canWake = Boolean(connection.mac_address)
  const server = connection.name

  const retry = async () => {
    setChecking(true)
    setStillOffline(false)
    let answered = false
    try {
      answered = await onRetry()
    } finally {
      setChecking(false)
      setStillOffline(!answered)
    }
  }

  let reason: string | null = null
  if (waiting) reason = t('offline.waking_title', { server })
  else if (wake?.phase === 'timeout') reason = t('offline.timeout_title', { server })
  else if (wake?.phase === 'failed') reason = t('offline.wake_failed', { error: errorText(wake.error, t) })
  else if (status) reason = describeFailure(status, t).error

  return (
    <div className="space-y-3">
      {reason && <p className="text-sm [overflow-wrap:anywhere] text-ink">{reason}</p>}
      <div className="flex flex-wrap gap-2">
        {waiting ? (
          <button type="button" className={buttonClass.compact} onClick={onStopWaking}>
            {t('offline.stop')}
            <span className="sr-only">: {server}</span>
          </button>
        ) : (
          <>
            {canWake && (
              <button type="button" className={buttonClass.compact} onClick={onWake}>
                <PowerIcon size={13} />
                {t('offline.wake')}
                <span className="sr-only">: {server}</span>
              </button>
            )}
            <button type="button" className={buttonClass.compact} onClick={() => void retry()} disabled={checking}>
              <RefreshIcon size={13} className={checking ? 'motion-safe:animate-spin' : undefined} />
              {checking ? t('offline.checking') : t('offline.retry')}
              <span className="sr-only">: {server}</span>
            </button>
          </>
        )}
      </div>
      <p role="status" className="sr-only">
        {stillOffline && !checking ? t('offline.still_offline', { server }) : ''}
      </p>
    </div>
  )
}
