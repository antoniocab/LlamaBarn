import { useEffect, useState } from 'react'
import type { RunningModel, RunningModels } from '../lib/api'
import { formatBytes, formatClock, formatContext } from '../lib/format'
import { EjectIcon } from './icons'
import { buttonClass } from './ui'

export interface RunningSnapshot {
  data: RunningModels
  /** Date.now() when the snapshot arrived; countdowns run from here. */
  receivedAt: number
}

interface ActiveMemoryBarProps {
  running: RunningSnapshot | null
  /** null until the first health check answers */
  connected: boolean | null
  unloading: ReadonlySet<string>
  onUnload: (name: string) => void
}

/** Models loaded in memory right now, refreshed by the caller every few seconds. */
export function ActiveMemoryBar({ running, connected, unloading, onUnload }: ActiveMemoryBarProps) {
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
          In memory
        </h2>
        {running && models.length > 0 && <Totals data={running.data} />}
      </div>

      {connected === false ? (
        <Notice>Memory use shows up here once Ollama is reachable again.</Notice>
      ) : !running ? (
        <ul className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]" aria-hidden="true">
          <li className="h-[9.5rem] animate-pulse rounded-xl border border-rail bg-stall" />
        </ul>
      ) : models.length === 0 ? (
        <Notice>
          No model is loaded. Ollama loads one when an app sends it a request, and unloads it after its keep-alive
          time.
        </Notice>
      ) : (
        <ul className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,20rem),1fr))]">
          {models.map((model) => (
            <LoadedModel
              key={model.name}
              model={model}
              remaining={model.expires_in === null ? null : model.expires_in - elapsed}
              unloading={unloading.has(model.name)}
              onUnload={onUnload}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 rounded-xl border border-dashed border-rail-strong px-4 py-5 text-hay">{children}</p>
}

function Totals({ data }: { data: RunningModels }) {
  const ram = data.total_size - data.total_vram
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      <div className="flex gap-1.5">
        <dt className="text-hay">GPU</dt>
        <dd className="font-mono text-ink">{formatBytes(data.total_vram)}</dd>
      </div>
      <div className="flex gap-1.5">
        <dt className="text-hay">RAM</dt>
        <dd className="font-mono text-ink">{formatBytes(ram)}</dd>
      </div>
      <div className="flex gap-1.5">
        <dt className="text-hay">Total</dt>
        <dd className="font-mono text-ink">{formatBytes(data.total_size)}</dd>
      </div>
    </dl>
  )
}

interface LoadedModelProps {
  model: RunningModel
  remaining: number | null
  unloading: boolean
  onUnload: (name: string) => void
}

function LoadedModel({ model, remaining, unloading, onUnload }: LoadedModelProps) {
  const gpuShare = model.size ? (model.size_vram / model.size) * 100 : 0
  const facts = [
    model.parameter_size,
    model.quantization_level,
    model.context_length ? `${formatContext(model.context_length)} context` : null,
  ].filter((fact): fact is string => Boolean(fact))

  return (
    <li className="flex flex-col gap-3.5 rounded-xl border border-rail bg-stall p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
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
        <button
          type="button"
          className={`${buttonClass.secondary} shrink-0 py-1.5`}
          onClick={() => onUnload(model.name)}
          disabled={unloading}
          aria-label={`Unload ${model.name}`}
        >
          <EjectIcon size={14} />
          {unloading ? 'Unloading…' : 'Unload'}
        </button>
      </div>

      <div>
        <div
          role="img"
          aria-label={`${formatBytes(model.size_vram)} on the GPU, ${formatBytes(model.size_ram)} in system RAM`}
          className="flex h-2.5 overflow-hidden rounded-[3px] bg-steel"
        >
          <div className="bg-ember" style={{ width: `${gpuShare}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap justify-between gap-x-4 text-xs">
          <p>
            <span className="text-hay">GPU </span>
            <span className="font-mono text-ink">{formatBytes(model.size_vram)}</span>
            <span className="font-mono text-ember"> {Math.round(gpuShare)}%</span>
          </p>
          <p>
            <span className="text-hay">RAM </span>
            <span className="font-mono text-ink">{formatBytes(model.size_ram)}</span>
          </p>
        </div>
      </div>

      <p className="border-t border-rail pt-3 text-xs text-hay">
        {model.keep_alive_forever ? (
          'Stays loaded until you unload it'
        ) : remaining === null ? (
          'Keep-alive not reported'
        ) : remaining <= 0 ? (
          'Unloading…'
        ) : (
          <>
            Unloads in <span className="font-mono text-ink">{formatClock(remaining)}</span>
          </>
        )}
      </p>
    </li>
  )
}
