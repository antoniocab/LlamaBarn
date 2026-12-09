import { useEffect, useState, type ReactNode } from 'react'
import type { RunningModel, RunningModels } from '../lib/api'
import { useExpertMode } from '../lib/expertMode'
import { formatClock } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { memoryFill, type Fill } from '../lib/memory'
import { AlertIcon, EjectIcon, PinIcon, SpinnerIcon } from './icons'
import { LearnMore } from './LearnMore'
import { buttonClass } from './ui'

export interface RunningSnapshot {
  data: RunningModels
  /** Date.now() when the snapshot arrived; countdowns run from here. */
  receivedAt: number
}

interface ActiveMemoryBarProps {
  /** null until the server first answers */
  running: RunningSnapshot | null
  /** GB of VRAM and of RAM set for the server, to show the memory in use against. */
  vramGb?: number | null
  ramGb?: number | null
  unloading: ReadonlySet<string>
  /** Models being pinned from here. */
  pinning?: ReadonlySet<string>
  onUnload: (name: string) => void
  /** Keep a model loaded until it is unloaded (keep_alive -1). */
  onPin?: (name: string) => void
}

const NONE: ReadonlySet<string> = new Set()

/** Models loaded in memory right now, refreshed by the caller every few seconds. */
export function ActiveMemoryBar({
  running,
  vramGb = null,
  ramGb = null,
  unloading,
  pinning = NONE,
  onUnload,
  onPin,
}: ActiveMemoryBarProps) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  const models = running?.data.models ?? []
  const counting = models.some((model) => model.expires_in !== null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!counting) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [counting])

  const elapsed = running ? Math.max(0, now - running.receivedAt) / 1000 : 0

  return (
    <section aria-labelledby="memory-title" className="pt-8">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <h2 id="memory-title" tabIndex={-1} className="text-base font-semibold text-ink focus:outline-none">
          {t('memory.title')}
        </h2>
        {running && models.length > 0 && <Totals data={running.data} vramGb={vramGb} ramGb={ramGb} />}
      </div>

      {!running ? (
        <ul className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]" aria-hidden="true">
          <li className="h-[9.5rem] animate-pulse rounded-xl border border-rail bg-stall" />
        </ul>
      ) : models.length === 0 ? (
        <Notice>
          {t('memory.empty')}
          {!expert && ` ${t('memory.empty_help')}`}
        </Notice>
      ) : (
        <ul className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]">
          {models.map((model) => (
            <LoadedModel
              key={model.name}
              model={model}
              remaining={model.expires_in === null ? null : model.expires_in - elapsed}
              unloading={unloading.has(model.name)}
              pinning={pinning.has(model.name)}
              onUnload={onUnload}
              onPin={onPin}
            />
          ))}
        </ul>
      )}
      {running && <LearnMore className="mt-3" summary={t('memory.learn')} text={t('learn.memory')} />}
    </section>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="mt-3 rounded-xl border border-dashed border-rail-strong px-4 py-5 text-hay">{children}</p>
}

function Totals({ data, vramGb, ramGb }: { data: RunningModels; vramGb: number | null; ramGb: number | null }) {
  const { t, format } = useI18n()
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      <div className="flex gap-1.5">
        <dt className="text-hay">{t('memory.gpu')}</dt>
        <dd className="font-mono text-ink">
          <MemoryAmount bytes={data.total_vram} capacityGb={vramGb} />
        </dd>
      </div>
      <div className="flex gap-1.5">
        <dt className="text-hay">{t('memory.ram')}</dt>
        <dd className="font-mono text-ink">
          <MemoryAmount bytes={Math.max(0, data.total_size - data.total_vram)} capacityGb={ramGb} />
        </dd>
      </div>
      <div className="flex gap-1.5">
        <dt className="text-hay">{t('memory.total')}</dt>
        <dd className="font-mono text-ink">{format.bytes(data.total_size)}</dd>
      </div>
    </dl>
  )
}

const FILL_TEXT: Record<Fill, string> = { ok: '', nearly: 'text-[#ffb07a]', over: 'text-alarm' }

/**
 * Memory in use; against what the server has when that is set (21.9 / 24 GB),
 * marked when nearly full or past it. Screen readers get it in words.
 */
export function MemoryAmount({ bytes, capacityGb }: { bytes: number; capacityGb: number | null }) {
  const { t, format } = useI18n()
  if (!capacityGb) return <>{format.bytes(bytes)}</>
  const fill = memoryFill(bytes, capacityGb)
  return (
    <span className={`inline-flex items-center gap-1 ${FILL_TEXT[fill]}`}>
      {fill !== 'ok' && <AlertIcon size={12} className="shrink-0" />}
      <span aria-hidden="true">{format.usage(bytes, capacityGb)}</span>
      <span className="sr-only">
        {t(`memory.usage_${fill}`, { used: format.bytes(bytes), capacity: format.gigabytes(capacityGb) })}
      </span>
    </span>
  )
}

interface LoadedModelProps {
  model: RunningModel
  remaining: number | null
  unloading: boolean
  pinning: boolean
  onUnload: (name: string) => void
  onPin?: (name: string) => void
}

function LoadedModel({ model, remaining, unloading, pinning, onUnload, onPin }: LoadedModelProps) {
  const { t, rich, format } = useI18n()
  const gpuShare = model.size ? (model.size_vram / model.size) * 100 : 0
  const facts = [
    model.parameter_size,
    model.quantization_level,
    model.context_length ? t('memory.context', { context: format.context(model.context_length) }) : null,
  ].filter((fact): fact is string => Boolean(fact))

  return (
    <li className="flex flex-col gap-3.5 rounded-xl border border-rail bg-stall p-4">
      <div className="min-w-0">
        <h3 className="font-mono text-[0.9375rem] leading-snug text-ink [overflow-wrap:anywhere]">{model.name}</h3>
        {facts.length > 0 && (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {facts.map((fact) => (
              <li key={fact} className="rounded-md bg-stall-raised px-1.5 py-0.5 font-mono text-xs text-hay">
                {fact}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <div
          role="img"
          aria-label={t('memory.split', { gpu: format.bytes(model.size_vram), ram: format.bytes(model.size_ram) })}
          className="flex h-2.5 overflow-hidden rounded-[3px] bg-steel"
        >
          <div className="bg-ember" style={{ width: `${gpuShare}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap justify-between gap-x-4 text-xs">
          <p>
            <span className="text-hay">{t('memory.gpu')} </span>
            <span className="font-mono text-ink">{format.bytes(model.size_vram)}</span>
            <span className="font-mono text-ember"> {format.percent(Math.round(gpuShare) / 100)}</span>
          </p>
          <p>
            <span className="text-hay">{t('memory.ram')} </span>
            <span className="font-mono text-ink">{format.bytes(model.size_ram)}</span>
          </p>
        </div>
      </div>

      {/* How long it stays, and the two ways to change that. */}
      <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-rail pt-3">
        <p className="mr-auto text-xs text-hay">
          {model.keep_alive_forever
            ? t('memory.forever')
            : remaining === null
              ? t('memory.no_keep_alive')
              : remaining <= 0
                ? t('memory.unloading')
                : rich('memory.unloads_in', {
                    time: <span className="font-mono text-ink">{formatClock(remaining)}</span>,
                  })}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {model.keep_alive_forever ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-ember/12 px-2.5 py-1.5 text-xs font-medium text-ember">
              <PinIcon size={13} />
              {t('memory.pinned')}
            </span>
          ) : (
            onPin && (
              <button
                type="button"
                // While pinning it keeps the focus but does nothing more.
                className={`${buttonClass.compact} aria-disabled:cursor-progress aria-disabled:opacity-70`}
                aria-disabled={pinning || undefined}
                disabled={unloading}
                onClick={pinning ? undefined : () => onPin(model.name)}
                aria-label={
                  pinning
                    ? t('memory.pinning_label', { model: model.name })
                    : t('memory.pin_label', { model: model.name })
                }
              >
                {pinning ? <SpinnerIcon size={13} /> : <PinIcon size={13} />}
                {pinning ? t('memory.pinning') : t('memory.pin')}
              </button>
            )
          )}
          <button
            type="button"
            className={buttonClass.compact}
            onClick={() => onUnload(model.name)}
            disabled={unloading}
            aria-label={t('memory.unload_label', { model: model.name })}
          >
            <EjectIcon size={13} />
            {unloading ? t('memory.unloading') : t('memory.unload')}
          </button>
        </div>
      </div>
    </li>
  )
}
