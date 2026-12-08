import { useEffect, useId, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import {
  api,
  type Connection,
  type LocalModel,
  type ModelDetails,
  type ParameterValue,
  type TuneParameters,
} from '../lib/api'
import { formatContext, formatNumber, MODEL_NAME, sameModel, suggestVariantName } from '../lib/format'
import {
  CONTEXT_HELP,
  CONTEXT_STEPS,
  GPU_HELP,
  matchesPreset,
  PRESETS,
  SLIDERS,
  SYSTEM_HELP,
  type ParamHelp,
  type ParamKey,
  type ParamValues,
  type SliderSpec,
} from '../lib/presets'
import { AlertIcon, ChevronIcon, CloseIcon, ResetIcon } from './icons'
import { Modal } from './Modal'
import { ColorDot } from './NodeIdentity'
import { NumberField } from './NumberField'
import { buttonClass, errorMessage, inputClass } from './ui'

const EDITED: ParamKey[] = ['num_ctx', 'temperature', 'top_p', 'top_k', 'repeat_penalty', 'num_gpu']

export interface TunerTarget {
  model: LocalModel
  /** Changes on every opening, so the panel starts fresh. */
  session: number
}

interface ModelTunerDrawerProps {
  /** The server the model is on. */
  connection: Connection
  target: TunerTarget | null
  open: boolean
  /** Installed models, to warn before replacing one. */
  existing: LocalModel[]
  onClose: () => void
  onSaved: (name: string) => void
}

export function ModelTunerDrawer({ connection, target, open, existing, onClose, onSaved }: ModelTunerDrawerProps) {
  const titleId = useId()
  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="drawer">
      {target && (
        <TunerPanel
          key={target.session}
          connection={connection}
          model={target.model}
          titleId={titleId}
          existing={existing}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </Modal>
  )
}

function readNumber(value: ParameterValue | ParameterValue[] | undefined): number | undefined {
  const first = Array.isArray(value) ? value[0] : value
  return typeof first === 'number' && Number.isFinite(first) ? first : undefined
}

type Origin = 'default' | 'model' | 'changed'

interface TunerPanelProps {
  connection: Connection
  model: LocalModel
  titleId: string
  existing: LocalModel[]
  onClose: () => void
  onSaved: (name: string) => void
}

function TunerPanel({ connection, model, titleId, existing, onClose, onSaved }: TunerPanelProps) {
  const [details, setDetails] = useState<ModelDetails | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [original, setOriginal] = useState<ParamValues>({})
  const [values, setValues] = useState<ParamValues>({})
  const [system, setSystem] = useState('')
  const [customName, setCustomName] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const formId = useId()
  const nameId = useId()
  const nameHelpId = useId()

  useEffect(() => {
    let current = true
    api.show(connection.id, model.name).then(
      (data) => {
        if (!current) return
        const set: ParamValues = {}
        for (const key of EDITED) {
          const number = readNumber(data.parameters[key])
          if (number !== undefined) set[key] = number
        }
        setDetails(data)
        setOriginal(set)
        setValues(set)
        setSystem(data.system ?? '')
      },
      (error: unknown) => {
        if (current) setLoadError(errorMessage(error))
      },
    )
    return () => {
      current = false
    }
  }, [connection.id, model.name, attempt])

  const origin = (key: ParamKey): Origin =>
    values[key] !== original[key] ? 'changed' : original[key] === undefined ? 'default' : 'model'
  const setParam = (key: ParamKey, value: number | undefined) => setValues((all) => ({ ...all, [key]: value }))
  const resetParam = (key: ParamKey) => setValues((all) => ({ ...all, [key]: original[key] }))

  const name = customName ?? suggestVariantName(model.name, values.num_ctx)
  const trimmed = name.trim()
  const nameProblem = !trimmed
    ? 'Give the variant a name.'
    : MODEL_NAME.test(trimmed)
      ? null
      : 'Use letters, digits and . _ - : / only, without spaces.'
  const replacesSelf = !nameProblem && sameModel(trimmed, model.name)
  const replacesOther = !nameProblem && !replacesSelf && existing.some((other) => sameModel(other.name, trimmed))

  const maxContext = details?.context_length ?? null
  const keptFromModel = details ? Object.keys(details.parameters).filter((key) => !EDITED.includes(key as ParamKey)) : []

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!details || nameProblem || saving) return
    const parameters: TuneParameters = {}
    for (const key of EDITED) {
      const value = values[key]
      if (value !== undefined) parameters[key] = value
    }
    setSaving(true)
    setSaveError(null)
    try {
      await api.tune(connection.id, {
        model: model.name,
        name: trimmed,
        parameters,
        ...(system.trim() ? { system } : {}),
      })
      onSaved(trimmed)
    } catch (error) {
      setSaveError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <header className="flex items-start gap-3 border-b border-rail px-5 py-4">
        <div className="min-w-0 flex-1">
          <h1 id={titleId}>
            <span className="block text-sm font-medium text-hay">Configure</span>
            <span className="mt-0.5 block font-mono text-base text-ink [overflow-wrap:anywhere]">{model.name}</span>
          </h1>
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-hay">
            on <ColorDot color={connection.color} size={8} />
            <span className="text-ink">{connection.name}</span>
          </p>
        </div>
        <button type="button" className={`${buttonClass.icon} -mr-1.5`} onClick={onClose} aria-label="Close" data-autofocus>
          <CloseIcon />
        </button>
      </header>

      <form id={formId} onSubmit={save} className="flex-1 space-y-7 overflow-y-auto px-5 pt-5 pb-8">
        {loadError ? (
          <div role="alert" className="rounded-xl border border-alarm/40 bg-alarm/10 p-4 text-[#ffc2c8]">
            <p>Couldn’t read this model’s settings: {loadError}</p>
            <button type="button" className={`${buttonClass.secondary} mt-3`} onClick={() => {
                setLoadError(null)
                setAttempt((n) => n + 1)
              }}
            >
              Try again
            </button>
          </div>
        ) : !details ? (
          <div className="space-y-4" aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-14 animate-pulse rounded-lg bg-stall-raised" />
            ))}
          </div>
        ) : (
          <>
            <ModelFacts details={details} />

            <fieldset>
              <legend className="font-medium text-ink">Presets</legend>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {PRESETS.map((preset) => {
                  const active = matchesPreset(values, preset)
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setValues((all) => ({ ...all, ...preset.values }))}
                      className={`flex flex-col justify-start rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? 'border-ember bg-ember/10'
                          : 'border-rail-strong bg-stall-raised hover:border-hay-dim'
                      }`}
                    >
                      <span className={`block font-medium ${active ? 'text-ember' : 'text-ink'}`}>{preset.label}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-hay">{preset.description}</span>
                    </button>
                  )
                })}
              </div>
            </fieldset>

            <ContextField
              value={values.num_ctx}
              origin={origin('num_ctx')}
              allowEmpty={original.num_ctx === undefined}
              maxContext={maxContext}
              onChange={(value) => setParam('num_ctx', value)}
              onReset={() => resetParam('num_ctx')}
            />

            <fieldset className="space-y-5">
              <legend className="mb-3 font-medium text-ink">Sampling</legend>
              {SLIDERS.map((spec) => (
                <SliderField
                  key={spec.key}
                  spec={spec}
                  value={values[spec.key]}
                  origin={origin(spec.key)}
                  allowEmpty={original[spec.key] === undefined}
                  onChange={(value) => setParam(spec.key, value)}
                  onReset={() => resetParam(spec.key)}
                />
              ))}
            </fieldset>

            <GpuField
              value={values.num_gpu}
              origin={origin('num_gpu')}
              // A variant keeps every parameter it is not sent, so going back to
              // automatic when the model sets a layer count needs an explicit -1.
              onChange={(value) => setParam('num_gpu', value === undefined && original.num_gpu !== undefined ? -1 : value)}
              onReset={() => resetParam('num_gpu')}
            />

            <details open={Boolean(details.system)} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-ink [&::-webkit-details-marker]:hidden">
                <ChevronIcon size={14} className="text-hay transition-transform group-open:rotate-90" />
                System prompt
                {system !== (details.system ?? '') && <span className="text-xs font-normal text-ember">Changed</span>}
              </summary>
              <textarea
                aria-label="System prompt"
                aria-describedby={`${formId}-system`}
                value={system}
                onChange={(event) => setSystem(event.target.value)}
                rows={6}
                placeholder="You are a senior engineer. Answer with working code."
                className={`${inputClass} mt-3 w-full resize-y font-mono text-[0.8125rem] leading-relaxed`}
              />
              <p id={`${formId}-system`} className="mt-1.5 text-xs text-hay">
                {SYSTEM_HELP.text}
              </p>
            </details>

            {keptFromModel.length > 0 && (
              <p className="text-xs text-hay">
                The variant also keeps the model’s{' '}
                {keptFromModel.map((key, index) => (
                  <span key={key}>
                    {index > 0 && (index === keptFromModel.length - 1 ? ' and ' : ', ')}
                    <span className="font-mono text-ink">{key}</span>
                  </span>
                ))}{' '}
                settings.
              </p>
            )}
          </>
        )}
      </form>

      <footer className="border-t border-rail bg-stall-raised/50 px-5 py-4">
        <label htmlFor={nameId} className="font-medium text-ink">
          Save as
        </label>
        <div className="mt-2 flex gap-2">
          <input
            id={nameId}
            form={formId}
            value={name}
            onChange={(event) => setCustomName(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={Boolean(nameProblem) || undefined}
            aria-describedby={nameHelpId}
            className={`${inputClass} min-w-0 flex-1 font-mono text-[0.8125rem]`}
          />
          {customName !== null && (
            <button type="button" className={buttonClass.quiet} onClick={() => setCustomName(null)}>
              Suggest
            </button>
          )}
        </div>
        <div id={nameHelpId} className="mt-2 space-y-2 text-xs">
          {nameProblem ? (
            <p className="text-alarm">{nameProblem}</p>
          ) : replacesSelf ? (
            <Warning>
              This replaces <span className="font-mono">{model.name}</span> itself with the new settings.
            </Warning>
          ) : replacesOther ? (
            <Warning>
              <span className="font-mono">{trimmed}</span> already exists. Saving replaces it.
            </Warning>
          ) : (
            <p className="text-hay">Saved as a new model next to the original, which stays as it is.</p>
          )}
        </div>
        {saveError && (
          <p role="alert" className="mt-3 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            {saveError}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={buttonClass.secondary} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            className={buttonClass.primary}
            disabled={!details || Boolean(nameProblem) || saving}
          >
            {saving ? 'Saving…' : replacesSelf || replacesOther ? 'Replace model' : 'Save variant'}
          </button>
        </div>
      </footer>
    </>
  )
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-1.5 text-[#ffb07a]">
      <AlertIcon size={14} className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  )
}

function ModelFacts({ details }: { details: ModelDetails }) {
  const facts: [string, string][] = []
  if (details.family) facts.push(['Family', details.family])
  if (details.parameter_size) facts.push(['Parameters', details.parameter_size])
  if (details.quantization_level) facts.push(['Quantization', details.quantization_level])
  if (details.context_length) facts.push(['Trained context', formatContext(details.context_length)])
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-rail p-3 text-sm">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-hay">{label}</dt>
            <dd className="font-mono text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      {details.capabilities.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Capabilities">
          {details.capabilities.map((capability) => (
            <li key={capability} className="rounded-md bg-stall-raised px-2 py-0.5 text-xs text-hay">
              {capability}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function OriginBadge({ origin, label, onReset }: { origin: Origin; label: string; onReset: () => void }) {
  if (origin === 'changed') {
    return (
      <span className="flex items-center gap-1">
        <span className="text-xs text-ember">Changed</span>
        <button
          type="button"
          onClick={onReset}
          aria-label={`Reset ${label}`}
          title="Reset"
          className="grid size-6 place-items-center rounded-md text-hay hover:bg-stall-raised hover:text-ink"
        >
          <ResetIcon size={13} />
        </button>
      </span>
    )
  }
  return <span className="text-xs text-hay-dim">{origin === 'model' ? 'Set by the model' : 'Ollama default'}</span>
}

interface ContextFieldProps {
  value: number | undefined
  origin: Origin
  allowEmpty: boolean
  maxContext: number | null
  onChange: (value: number | undefined) => void
  onReset: () => void
}

function ContextField({ value, origin, allowEmpty, maxContext, onChange, onReset }: ContextFieldProps) {
  const inputId = useId()
  const hintId = useId()
  const tooLong = value !== undefined && maxContext !== null && value > maxContext
  return (
    <div>
      <div className="flex items-center gap-3">
        <label htmlFor={inputId} className="font-medium text-ink">
          Context length
        </label>
        <OriginBadge origin={origin} label="context length" onReset={onReset} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Common context lengths">
        {CONTEXT_STEPS.map((tokens) => (
          <button
            key={tokens}
            type="button"
            aria-pressed={value === tokens}
            onClick={() => onChange(tokens)}
            className={`min-w-12 rounded-md border px-2 py-1 font-mono text-xs transition-colors ${
              value === tokens
                ? 'border-ember bg-ember text-night'
                : maxContext !== null && tokens > maxContext
                  ? 'border-dashed border-rail-strong text-hay-dim hover:text-hay'
                  : 'border-rail-strong text-ink hover:border-hay-dim'
            }`}
          >
            {formatContext(tokens)}
          </button>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <NumberField
          id={inputId}
          value={value}
          onChange={onChange}
          min={256}
          max={16_777_216}
          integer
          allowEmpty={allowEmpty}
          placeholder="Ollama default"
          describedBy={hintId}
          className="w-36"
        />
        <span className="text-xs text-hay">tokens</span>
      </div>
      <Help id={hintId} help={CONTEXT_HELP} className="mt-1.5">
        {tooLong && (
          <Caution>
            Longer than the {formatContext(maxContext)} tokens this model was trained on; answers usually get worse past
            that point.
          </Caution>
        )}
      </Help>
    </div>
  )
}

interface SliderFieldProps {
  spec: SliderSpec
  value: number | undefined
  origin: Origin
  allowEmpty: boolean
  onChange: (value: number | undefined) => void
  onReset: () => void
}

function SliderField({ spec, value, origin, allowEmpty, onChange, onReset }: SliderFieldProps) {
  const inputId = useId()
  const hintId = useId()
  const shown = value ?? spec.fallback
  const clamped = Math.min(Math.max(shown, spec.min), spec.max)
  const fill = ((clamped - spec.min) / (spec.max - spec.min)) * 100
  return (
    <div>
      <div className="flex items-center gap-3">
        <label htmlFor={inputId} className="text-ink">
          {spec.label}
        </label>
        <OriginBadge origin={origin} label={spec.label} onReset={onReset} />
        <NumberField
          id={inputId}
          value={value}
          onChange={onChange}
          min={0}
          max={spec.inputMax}
          integer={spec.integer}
          allowEmpty={allowEmpty}
          placeholder={formatNumber(spec.fallback)}
          describedBy={hintId}
          className="ml-auto w-20 text-right"
        />
      </div>
      <input
        type="range"
        className="fader mt-1"
        aria-label={spec.label}
        aria-describedby={hintId}
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={clamped}
        data-unset={value === undefined ? '' : undefined}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Math.round(Number(event.target.value) * 1000) / 1000)}
      />
      <Help id={hintId} help={spec.help} />
    </div>
  )
}

interface GpuFieldProps {
  value: number | undefined
  origin: Origin
  onChange: (value: number | undefined) => void
  onReset: () => void
}

function GpuField({ value, origin, onChange, onReset }: GpuFieldProps) {
  const inputId = useId()
  const hintId = useId()
  return (
    <div>
      <div className="flex items-center gap-3">
        <label htmlFor={inputId} className="font-medium text-ink">
          GPU layers
        </label>
        <OriginBadge origin={origin} label="GPU layers" onReset={onReset} />
        <NumberField
          id={inputId}
          value={value === -1 ? undefined : value}
          onChange={onChange}
          min={0}
          max={10_000}
          integer
          allowEmpty
          placeholder="Automatic"
          describedBy={hintId}
          className="ml-auto w-28 text-right"
        />
      </div>
      <Help id={hintId} help={GPU_HELP} className="mt-1.5" />
    </div>
  )
}

/** A setting's help: what it does and typical values, then what it costs in VRAM. */
function Help({
  id,
  help,
  className = '',
  children,
}: {
  id: string
  help: ParamHelp
  className?: string
  children?: ReactNode
}) {
  return (
    <div id={id} className={`space-y-1.5 text-xs ${className}`}>
      <p className="text-hay">{help.text}</p>
      {help.vram && <Caution>{help.vram}</Caution>}
      {children}
    </div>
  )
}

function Caution({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-1.5 text-[#ffb07a]">
      <AlertIcon size={13} className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  )
}
