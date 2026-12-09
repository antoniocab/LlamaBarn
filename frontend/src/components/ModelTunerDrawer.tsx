import { Fragment, useEffect, useId, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import {
  api,
  type Connection,
  type LocalModel,
  type ModelDetails,
  type ParameterValue,
  type TuneParameters,
} from '../lib/api'
import { errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { MODEL_NAME, sameModel, suggestVariantName } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { kvCacheBytes, memoryFit } from '../lib/memory'
import { CONTEXT_STEPS, EDITED, SLIDERS, type ParamKey, type ParamValues, type SliderSpec } from '../lib/presets'
import { AlertIcon, CheckIcon, ChevronIcon, CloseIcon, ResetIcon } from './icons'
import { LearnMore } from './LearnMore'
import { Modal } from './Modal'
import { ModelfileInspector } from './ModelfileInspector'
import { ColorDot } from './NodeIdentity'
import { NumberField } from './NumberField'
import { TunerPresets } from './TunerPresets'
import { buttonClass, inputClass } from './ui'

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
  /** Names of the models loaded in memory, which a replacement unloads. */
  loaded?: ReadonlySet<string>
  onClose: () => void
  onSaved: (name: string) => void
}

const NONE: ReadonlySet<string> = new Set()

export function ModelTunerDrawer({
  connection,
  target,
  open,
  existing,
  loaded = NONE,
  onClose,
  onSaved,
}: ModelTunerDrawerProps) {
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
          loaded={loaded}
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
  loaded: ReadonlySet<string>
  onClose: () => void
  onSaved: (name: string) => void
}

function TunerPanel({ connection, model, titleId, existing, loaded, onClose, onSaved }: TunerPanelProps) {
  const { t, rich } = useI18n()
  const { expert } = useExpertMode()
  const [details, setDetails] = useState<ModelDetails | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [original, setOriginal] = useState<ParamValues>({})
  const [values, setValues] = useState<ParamValues>({})
  const [system, setSystem] = useState('')
  const [customName, setCustomName] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<unknown>(null)
  const formId = useId()
  const nameId = useId()
  const nameHelpId = useId()
  const systemHelpId = useId()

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
        if (current) setLoadError(error)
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
  const applyPreset = (preset: ParamValues, presetSystem: string | null) => {
    setValues((all) => ({ ...all, ...preset }))
    if (presetSystem !== null) setSystem(presetSystem)
  }

  const name = customName ?? suggestVariantName(model.name, values.num_ctx)
  const trimmed = name.trim()
  const nameProblem = !trimmed ? t('tuner.name_required') : MODEL_NAME.test(trimmed) ? null : t('tuner.name_invalid')
  const replacesSelf = !nameProblem && sameModel(trimmed, model.name)
  const replacesOther = !nameProblem && !replacesSelf && existing.some((other) => sameModel(other.name, trimmed))
  const replacesLoaded = (replacesSelf || replacesOther) && [...loaded].some((other) => sameModel(other, trimmed))

  const maxContext = details?.context_length ?? null
  const keptFromModel = details ? Object.keys(details.parameters).filter((key) => !EDITED.includes(key as ParamKey)) : []
  const originalSystem = details?.system ?? ''
  const systemChanged = system !== originalSystem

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
        // Untouched, the variant keeps the model's own prompt. Emptied, it has
        // none: the empty string is how the API is told to remove it.
        ...(systemChanged ? { system } : {}),
      })
      onSaved(trimmed)
    } catch (error) {
      setSaveError(error)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <header className="flex items-start gap-3 border-b border-rail px-5 py-4">
        <div className="min-w-0 flex-1">
          <h1 id={titleId}>
            <span className="block text-sm font-medium text-hay">{t('tuner.heading')}</span>
            <span className="mt-0.5 block font-mono text-base text-ink [overflow-wrap:anywhere]">{model.name}</span>
          </h1>
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-hay">
            {rich('tuner.on', {
              server: (
                <>
                  <ColorDot color={connection.color} size={8} />
                  <span className="text-ink">{connection.name}</span>
                </>
              ),
            })}
          </p>
        </div>
        <button
          type="button"
          className={`${buttonClass.icon} -mr-1.5`}
          onClick={onClose}
          aria-label={t('common.close')}
          data-autofocus
        >
          <CloseIcon />
        </button>
      </header>

      <form id={formId} onSubmit={save} className="flex-1 space-y-7 overflow-y-auto px-5 pt-5 pb-8">
        {loadError !== null ? (
          <div role="alert" className="rounded-xl border border-alarm/40 bg-alarm/10 p-4 text-[#ffc2c8]">
            <p>{t('tuner.load_error', { error: errorText(loadError, t) })}</p>
            <button
              type="button"
              className={`${buttonClass.secondary} mt-3`}
              onClick={() => {
                setLoadError(null)
                setAttempt((n) => n + 1)
              }}
            >
              {t('common.try_again')}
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

            <TunerPresets values={values} system={system} onApply={applyPreset} />

            <ContextField
              value={values.num_ctx}
              origin={origin('num_ctx')}
              allowEmpty={original.num_ctx === undefined}
              maxContext={maxContext}
              details={details}
              modelSize={model.size}
              server={connection}
              cpuOnly={values.num_gpu === 0}
              onChange={(value) => setParam('num_ctx', value)}
              onReset={() => resetParam('num_ctx')}
            />

            <fieldset className="space-y-5">
              <legend className="mb-3 font-medium text-ink">{t('tuner.sampling')}</legend>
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
              layerCount={details.layer_count}
              origin={origin('num_gpu')}
              // A variant keeps every parameter it is not sent, so going back to
              // automatic when the model sets a layer count needs an explicit -1.
              onChange={(value) => setParam('num_gpu', value === undefined && original.num_gpu !== undefined ? -1 : value)}
              onReset={() => resetParam('num_gpu')}
            />

            <details open={Boolean(details.system)} className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-ink [&::-webkit-details-marker]:hidden">
                <ChevronIcon size={14} className="text-hay transition-transform group-open:rotate-90" />
                {t('tuner.system')}
                {systemChanged && <span className="text-xs font-normal text-ember">{t('common.changed')}</span>}
              </summary>
              <textarea
                aria-label={t('tuner.system')}
                aria-describedby={expert ? undefined : systemHelpId}
                value={system}
                onChange={(event) => setSystem(event.target.value)}
                rows={6}
                placeholder={t('tuner.system_placeholder')}
                className={`${inputClass} mt-3 w-full resize-y font-mono text-[0.8125rem] leading-relaxed`}
              />
              {!expert && (
                <p id={systemHelpId} className="mt-1.5 text-xs text-hay">
                  {t('help.system')}
                </p>
              )}
              <LearnMore className="mt-2" text={t('learn.system')} topic={t('tuner.system')} />
            </details>

            {keptFromModel.length > 0 && <KeptSettings keys={keptFromModel} />}

            <ModelfileInspector details={details} />
          </>
        )}
      </form>

      <footer className="border-t border-rail bg-stall-raised/50 px-5 py-4">
        <label htmlFor={nameId} className="font-medium text-ink">
          {t('tuner.save_as')}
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
            aria-describedby={nameProblem || replacesSelf || replacesOther || !expert ? nameHelpId : undefined}
            className={`${inputClass} min-w-0 flex-1 font-mono text-[0.8125rem]`}
          />
          {customName !== null && (
            <button type="button" className={buttonClass.quiet} onClick={() => setCustomName(null)}>
              {t('tuner.suggest')}
            </button>
          )}
        </div>
        <div id={nameHelpId} className="mt-2 space-y-2 text-xs">
          {nameProblem ? (
            <p className="text-alarm">{nameProblem}</p>
          ) : replacesSelf || replacesOther ? (
            <Warning>
              {replacesSelf
                ? rich('tuner.replaces_self', { model: <span className="font-mono">{model.name}</span> })
                : rich('tuner.replaces_other', { model: <span className="font-mono">{trimmed}</span> })}
              {replacesLoaded && ` ${t('tuner.replaces_loaded')}`}
            </Warning>
          ) : (
            !expert && <p className="text-hay">{t('tuner.new_model')}</p>
          )}
        </div>
        {saveError !== null && (
          <p role="alert" className="mt-3 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            {errorText(saveError, t)}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={buttonClass.secondary} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form={formId}
            className={buttonClass.primary}
            disabled={!details || Boolean(nameProblem) || saving}
          >
            {saving ? t('common.saving') : replacesSelf || replacesOther ? t('tuner.replace') : t('tuner.save')}
          </button>
        </div>
      </footer>
    </>
  )
}

/** The model's other settings, which the variant keeps as they are. */
function KeptSettings({ keys }: { keys: string[] }) {
  const { locale, rich } = useI18n()
  // The words between the names ("and", "y"…) come from the language; the names stay in monospace.
  const parts = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).formatToParts(keys)
  return (
    <p className="text-xs text-hay">
      {rich('tuner.kept', {
        settings: parts.map((part, index) =>
          part.type === 'element' ? (
            <span key={index} className="font-mono text-ink">
              {part.value}
            </span>
          ) : (
            <Fragment key={index}>{part.value}</Fragment>
          ),
        ),
      })}
    </p>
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
  const { t, format } = useI18n()
  const facts: [string, string][] = []
  if (details.family) facts.push([t('fact.family'), details.family])
  if (details.parameter_size) facts.push([t('fact.parameters'), details.parameter_size])
  if (details.quantization_level) facts.push([t('fact.quantization'), details.quantization_level])
  if (details.context_length) facts.push([t('fact.trained_context'), format.context(details.context_length)])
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
        <ul className="flex flex-wrap gap-1.5" aria-label={t('tuner.capabilities')}>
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
  const { t } = useI18n()
  if (origin === 'changed') {
    return (
      <span className="flex items-center gap-1">
        <span className="text-xs text-ember">{t('common.changed')}</span>
        <button
          type="button"
          onClick={onReset}
          aria-label={t('origin.reset_label', { setting: label })}
          title={t('origin.reset')}
          className="grid size-6 place-items-center rounded-md text-hay hover:bg-stall-raised hover:text-ink"
        >
          <ResetIcon size={13} />
        </button>
      </span>
    )
  }
  return <span className="text-xs text-hay-dim">{t(origin === 'model' ? 'origin.model' : 'origin.default')}</span>
}

interface ContextFieldProps {
  value: number | undefined
  origin: Origin
  allowEmpty: boolean
  maxContext: number | null
  /** For the size of the KV cache: layers and attention heads. */
  details: ModelDetails
  /** The model's size on disk, in bytes. */
  modelSize: number
  /** The server the model is on, with the memory set for it to compare the estimate with. */
  server: Pick<Connection, 'name' | 'vram_gb' | 'ram_gb'>
  /** GPU layers set to 0: the model goes in RAM only. */
  cpuOnly: boolean
  onChange: (value: number | undefined) => void
  onReset: () => void
}

function ContextField({
  value,
  origin,
  allowEmpty,
  maxContext,
  details,
  modelSize,
  server,
  cpuOnly,
  onChange,
  onReset,
}: ContextFieldProps) {
  const { t, format } = useI18n()
  const { expert } = useExpertMode()
  const inputId = useId()
  const hintId = useId()
  const estimateId = useId()
  const tooLong = value !== undefined && maxContext !== null && value > maxContext
  const label = t('param.num_ctx')
  // Only when the model's metadata tells its layers and attention heads.
  const canEstimate = kvCacheBytes(details, 1) !== null
  const kvBytes = value === undefined ? null : kvCacheBytes(details, value)
  const describedBy = [expert && !tooLong ? null : hintId, kvBytes === null ? null : estimateId].filter(Boolean)
  return (
    <div>
      <div className="flex items-center gap-3">
        <label htmlFor={inputId} className="font-medium text-ink">
          {label}
        </label>
        <OriginBadge origin={origin} label={label} onReset={onReset} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label={t('tuner.common_contexts')}>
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
            {format.context(tokens)}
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
          placeholder={t('param.num_ctx_placeholder')}
          describedBy={describedBy.length ? describedBy.join(' ') : undefined}
          className="w-36"
        />
        <span className="text-xs text-hay">{t('tuner.tokens')}</span>
      </div>
      <Help id={hintId} text={t('help.num_ctx')} vram={t('help.num_ctx_vram')} className="mt-1.5">
        {tooLong && <Caution>{t('tuner.too_long', { max: format.context(maxContext) })}</Caution>}
      </Help>
      {value !== undefined && kvBytes !== null ? (
        <MemoryEstimate
          id={estimateId}
          modelBytes={modelSize}
          kvBytes={kvBytes}
          context={value}
          server={server}
          cpuOnly={cpuOnly}
        />
      ) : (
        canEstimate && !expert && <p className="mt-2.5 text-xs text-hay">{t('estimate.pick')}</p>
      )}
      <LearnMore className="mt-1.5" text={t('learn.num_ctx')} topic={label} />
    </div>
  )
}

/**
 * What the chosen context adds to the model in memory: its FP16 KV cache. An
 * estimate: Ollama also needs some memory for its compute buffers. With the
 * server's memory set, it says whether the total fits there: in green, amber or
 * red, in expert mode too. With 0 GPU layers only the RAM counts.
 */
function MemoryEstimate({
  id,
  modelBytes,
  kvBytes,
  context,
  server,
  cpuOnly,
}: {
  id: string
  modelBytes: number
  kvBytes: number
  context: number
  server: Pick<Connection, 'name' | 'vram_gb' | 'ram_gb'>
  cpuOnly: boolean
}) {
  const { t, format } = useI18n()
  const titleId = useId()
  const { vram_gb: vram, ram_gb: ram } = server
  const fit = memoryFit(modelBytes + kvBytes, vram, ram, cpuOnly)
  const values = {
    server: server.name,
    vram: format.gigabytes(vram ?? 0),
    ram: format.gigabytes(ram ?? 0),
    memory: format.gigabytes((vram ?? 0) + (ram ?? 0)),
  }
  return (
    <div id={id} role="group" aria-labelledby={titleId} className="mt-3 rounded-lg border border-rail px-3 py-2.5">
      <p id={titleId} className="text-xs font-medium text-ink">
        {t('estimate.title')}
      </p>
      <dl className="mt-2 grid grid-cols-3 gap-x-3">
        <div>
          <dt className="text-xs text-hay">{t('estimate.model')}</dt>
          <dd className="mt-0.5 font-mono text-sm text-ink">{format.bytes(modelBytes)}</dd>
        </div>
        <div>
          <dt className="text-xs text-hay">
            <span aria-hidden="true">+ </span>
            {t('estimate.kv')}
          </dt>
          <dd className="mt-0.5 font-mono text-sm text-ink">{format.bytes(kvBytes)}</dd>
        </div>
        <div>
          <dt className="text-xs text-hay">
            <span aria-hidden="true">≈ </span>
            {t('estimate.total')}
          </dt>
          <dd className="mt-0.5 font-mono text-sm font-semibold text-ember">{format.bytes(modelBytes + kvBytes)}</dd>
        </div>
      </dl>
      {(fit === 'vram' || fit === 'ram') && (
        <p className="mt-2 flex gap-1.5 text-xs text-sprout">
          <CheckIcon size={13} className="mt-px shrink-0" />
          <span>{t(fit === 'vram' ? 'estimate.fits_vram' : 'estimate.fits_ram', values)}</span>
        </p>
      )}
      {fit === 'spill' && (
        <div className="mt-2 text-xs">
          <Caution>{t('estimate.spills', values)}</Caution>
        </div>
      )}
      {fit === 'over' && (
        <p className="mt-2 flex gap-1.5 rounded-md border border-alarm/40 bg-alarm/10 px-2.5 py-2 text-xs font-medium text-[#ffc2c8]">
          <AlertIcon size={13} className="mt-px shrink-0" />
          <span>{t(cpuOnly ? 'estimate.too_big_ram' : 'estimate.too_big', values)}</span>
        </p>
      )}
      <p className="mt-2 text-xs text-hay">{t('estimate.note', { context: format.context(context) })}</p>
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
  const { t, format } = useI18n()
  const { expert } = useExpertMode()
  const inputId = useId()
  const hintId = useId()
  const label = t(`param.${spec.key}`)
  const shown = value ?? spec.fallback
  const clamped = Math.min(Math.max(shown, spec.min), spec.max)
  const fill = ((clamped - spec.min) / (spec.max - spec.min)) * 100
  const describedBy = expert ? undefined : hintId
  return (
    <div>
      <div className="flex items-center gap-3">
        <label htmlFor={inputId} className="text-ink">
          {label}
        </label>
        <OriginBadge origin={origin} label={label} onReset={onReset} />
        <NumberField
          id={inputId}
          value={value}
          onChange={onChange}
          min={0}
          max={spec.inputMax}
          integer={spec.integer}
          allowEmpty={allowEmpty}
          placeholder={format.number(spec.fallback)}
          describedBy={describedBy}
          className="ml-auto w-20 text-right"
        />
      </div>
      <input
        type="range"
        className="fader mt-1"
        aria-label={label}
        aria-describedby={describedBy}
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={clamped}
        data-unset={value === undefined ? '' : undefined}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Math.round(Number(event.target.value) * 1000) / 1000)}
      />
      <Help id={hintId} text={t(`help.${spec.key}`)} />
      <LearnMore className="mt-1.5" text={t(`learn.${spec.key}`)} topic={label} />
    </div>
  )
}

interface GpuFieldProps {
  value: number | undefined
  /** How many layers the model has, from its metadata. */
  layerCount: number | null
  origin: Origin
  onChange: (value: number | undefined) => void
  onReset: () => void
}

function GpuField({ value, layerCount, origin, onChange, onReset }: GpuFieldProps) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  const inputId = useId()
  const hintId = useId()
  const totalId = useId()
  const label = t('param.num_gpu')
  const describedBy = [layerCount === null ? null : totalId, expert ? null : hintId].filter(Boolean)
  return (
    <div>
      <div className="flex items-center gap-3">
        <label htmlFor={inputId} className="font-medium text-ink">
          {label}
        </label>
        <OriginBadge origin={origin} label={label} onReset={onReset} />
        <NumberField
          id={inputId}
          value={value === -1 ? undefined : value}
          onChange={onChange}
          min={0}
          max={10_000}
          integer
          allowEmpty
          placeholder={t('param.num_gpu_placeholder')}
          describedBy={describedBy.length ? describedBy.join(' ') : undefined}
          className="ml-auto w-28 text-right"
        />
      </div>
      {layerCount !== null && (
        <p id={totalId} className="mt-1 text-right text-xs text-hay">
          {t('tuner.layers_total', { count: layerCount })}
        </p>
      )}
      <Help id={hintId} text={t('help.num_gpu')} vram={t('help.num_gpu_vram')} className="mt-1.5" />
      <LearnMore className="mt-1.5" text={t('learn.num_gpu')} topic={label} />
    </div>
  )
}

/**
 * A setting's help: what it does and typical values, then what it costs in
 * VRAM. Expert mode leaves both out; warnings about the value (children) stay.
 */
function Help({
  id,
  text,
  vram,
  className = '',
  children,
}: {
  id: string
  text: string
  vram?: string
  className?: string
  children?: ReactNode
}) {
  const { expert } = useExpertMode()
  if (expert && !children) return null
  return (
    <div id={id} className={`space-y-1.5 text-xs ${className}`}>
      {!expert && <p className="text-hay">{text}</p>}
      {!expert && vram && <Caution>{vram}</Caution>}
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

