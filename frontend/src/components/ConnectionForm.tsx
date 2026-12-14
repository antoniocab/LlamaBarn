import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ApiError, api, type Connection, type ConnectionInput, type TestResult } from '../lib/api'
import {
  FIELDS,
  PALETTE,
  checkUrl,
  defaultColor,
  gbText,
  shortHost,
  toInput,
  validateConnection,
  type ConnectionValues,
  type Field,
  type FieldErrors,
} from '../lib/connections'
import { describeFailure, errorText, problemText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { AlertIcon, CheckIcon, ChevronIcon } from './icons'
import { buttonClass, inputClass } from './ui'

type TestState =
  | { phase: 'idle' }
  | { phase: 'testing' }
  | { phase: 'done'; result: TestResult }
  | { phase: 'error'; error: unknown }

interface ConnectionFormProps {
  /** Saved servers, to point out a duplicate before sending anything. */
  connections: Connection[]
  /** The server being edited; absent when adding one. */
  editing?: Connection
  /** A URL to offer with one click, such as an Ollama on this machine. */
  suggestedUrl?: string
  submitLabel: string
  busyLabel: string
  save: (input: ConnectionInput) => Promise<Connection>
  onSaved: (connection: Connection) => void
  onCancel?: () => void
  /** Controls at the start of the button row, such as Remove. */
  extraActions?: ReactNode
  /** Mark the name field for the dialog to focus when it opens. */
  focusFirst?: boolean
}

function initialValues(
  connections: Connection[],
  editing: Connection | undefined,
  decimalSeparator: string,
): ConnectionValues {
  return {
    name: editing?.name ?? '',
    url: editing?.url ?? '',
    color: editing ? (editing.color ?? '') : defaultColor(connections),
    chat_url: editing?.chat_url ?? '',
    mac_address: editing?.mac_address ?? '',
    wol_broadcast: editing?.wol_broadcast ?? '',
    vram_gb: gbText(editing?.vram_gb ?? null, decimalSeparator),
    ram_gb: gbText(editing?.ram_gb ?? null, decimalSeparator),
  }
}

function without(errors: FieldErrors, field: Field): FieldErrors {
  const next = { ...errors }
  delete next[field]
  return next
}

/** The API's problems with single fields, with its English message for codes without a translation. */
function apiProblems(error: ApiError): FieldErrors {
  const found: FieldErrors = {}
  for (const [name, message] of Object.entries(error.fields)) {
    if (!(FIELDS as string[]).includes(name)) continue
    const problem = error.fieldCodes[name]
    found[name as Field] = { code: problem?.code ?? '', params: problem?.params, message }
  }
  return found
}

/**
 * Name, URL, color, chat link, memory and Wake-on-LAN details of one Ollama server.
 * A field's problem shows when it loses focus after being edited, or when the
 * form is sent, and goes away as soon as the field is fixed. Duplicates are
 * caught here and again by the API, whose answers land on the same fields.
 */
export function ConnectionForm({
  connections,
  editing,
  suggestedUrl,
  submitLabel,
  busyLabel,
  save,
  onSaved,
  onCancel,
  extraActions,
  focusFirst = false,
}: ConnectionFormProps) {
  const { t, rich, format } = useI18n()
  const { expert } = useExpertMode()
  const base = useId()
  const idOf = (field: Field) => `${base}-${field}`
  const memoryHintId = `${base}-memory-hint`
  const [values, setValues] = useState(() => initialValues(connections, editing, format.decimalSeparator))
  const [errors, setErrors] = useState<FieldErrors>({})
  const edited = useRef(new Set<Field>())
  // A field to focus after the next render (the Wake-on-LAN section may have to open first).
  const focusTarget = useRef<Field | null>(null)
  const [wolOpen, setWolOpen] = useState(Boolean(editing?.mac_address || editing?.wol_broadcast))
  const [test, setTest] = useState<TestState>({ phase: 'idle' })
  const testRound = useRef(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<unknown>(null)
  const [announcement, setAnnouncement] = useState('')
  const announceTimer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(announceTimer.current), [])

  useEffect(() => {
    const field = focusTarget.current
    if (!field) return
    focusTarget.current = null
    const id = `${base}-${field}`
    const element =
      field === 'color'
        ? (document.querySelector<HTMLInputElement>(`input[name="${id}"]:checked`) ??
          document.querySelector<HTMLInputElement>(`input[name="${id}"]`))
        : document.getElementById(id)
    element?.focus()
  })

  const findProblems = (current: ConnectionValues) => validateConnection(current, connections, editing?.id)

  const showProblems = (found: FieldErrors) => {
    setErrors(found)
    const first = FIELDS.find((field) => found[field])
    if (!first) return
    if (first === 'mac_address' || first === 'wol_broadcast') setWolOpen(true)
    focusTarget.current = first
  }

  const change = (field: Field, value: string) => {
    const next = { ...values, [field]: value }
    setValues(next)
    edited.current.add(field)
    // A problem already shown follows the typing: it updates, or goes once fixed.
    if (errors[field]) {
      const problem = findProblems(next)[field]
      setErrors((current) => (problem ? { ...current, [field]: problem } : without(current, field)))
    }
    if (field === 'url') {
      testRound.current += 1
      setTest({ phase: 'idle' })
    }
    window.clearTimeout(announceTimer.current)
    setAnnouncement('')
  }

  const label = (field: Field) => t(`field.${field}`)

  const blur = (field: Field) => {
    if (!edited.current.has(field)) return
    const problem = findProblems(values)[field]
    if (!problem) return
    setErrors((current) => ({ ...current, [field]: problem }))
    // One message, a moment after the screen reader has announced the next field.
    window.clearTimeout(announceTimer.current)
    const message = t('form.announce', { field: label(field), problem: problemText(problem, t) })
    announceTimer.current = window.setTimeout(() => setAnnouncement(message), 500)
  }

  const runTest = async () => {
    const problem = checkUrl(values.url)
    if (problem) {
      focusTarget.current = 'url'
      setErrors((current) => ({ ...current, url: problem }))
      return
    }
    const round = ++testRound.current
    setTest({ phase: 'testing' })
    try {
      const result = await api.testConnection(values.url.trim(), editing?.id)
      if (round === testRound.current) setTest({ phase: 'done', result })
    } catch (error) {
      if (round !== testRound.current) return
      const urlProblem = error instanceof ApiError ? apiProblems(error).url : undefined
      if (urlProblem) {
        focusTarget.current = 'url'
        setTest({ phase: 'idle' })
        setErrors((current) => ({ ...current, url: urlProblem }))
      } else {
        setTest({ phase: 'error', error })
      }
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    setSaveError(null)
    const found = findProblems(values)
    if (Object.keys(found).length > 0) {
      showProblems(found)
      return
    }
    setSaving(true)
    try {
      const saved = await save(toInput(values))
      onSaved(saved)
    } catch (error) {
      const problems = error instanceof ApiError ? apiProblems(error) : {}
      if (Object.keys(problems).length > 0) showProblems(problems)
      else setSaveError(error)
    } finally {
      setSaving(false)
    }
  }

  const problem = (name: Field) => {
    const found = errors[name]
    return found ? problemText(found, t) : undefined
  }

  const field = (name: Field) => ({
    id: idOf(name),
    label: label(name),
    value: values[name],
    error: problem(name),
    onChange: (value: string) => change(name, value),
    onBlur: () => blur(name),
  })

  // Expert mode leaves out the explanations, not the problems.
  const hint = (text: ReactNode) => (expert ? undefined : text)

  return (
    <form noValidate onSubmit={submit} className="space-y-5">
      <TextField {...field('name')} hint={hint(t('form.hint.name'))} required focusFirst={focusFirst} />

      <TextField {...field('url')} hint={hint(t('form.hint.url'))} type="url" required machine>
        {suggestedUrl && !values.url.trim() && (
          <button
            type="button"
            className="mt-1.5 text-sm text-ember underline-offset-4 hover:underline"
            onClick={() => change('url', suggestedUrl)}
          >
            {rich('form.use_url', { url: <span className="font-mono">{suggestedUrl}</span> })}
          </button>
        )}
        <div className="mt-2.5 flex flex-wrap items-start gap-x-3 gap-y-2">
          <button
            type="button"
            className={`${buttonClass.secondary} py-1.5`}
            onClick={runTest}
            disabled={test.phase === 'testing'}
          >
            {test.phase === 'testing' ? t('form.testing') : t('form.test')}
          </button>
          <div role="status" className="min-w-0 flex-1 basis-60 pt-1.5 text-sm">
            <TestOutcome test={test} />
          </div>
        </div>
      </TextField>

      <ColorField
        name={idOf('color')}
        value={values.color}
        error={problem('color')}
        errorId={`${idOf('color')}-error`}
        onChange={(value) => change('color', value)}
      />

      <TextField
        {...field('chat_url')}
        optional
        // Kept in expert mode: it says how to write the field.
        hint={rich('form.hint.chat_url', {
          placeholder: <span className="font-mono">{'{model}'}</span>,
          example: (
            <span className="font-mono [overflow-wrap:anywhere]">{'http://192.168.1.50:3000/?models={model}'}</span>
          ),
        })}
        type="url"
        machine
      />

      {/* One hint for both: what LlamaBarn does with them. */}
      <fieldset>
        <legend className="font-medium text-ink">
          {t('form.memory')} <span className="font-normal text-hay">{t('common.optional')}</span>
        </legend>
        {!expert && (
          <p id={memoryHintId} className="mt-0.5 text-xs text-hay">
            {t('form.hint.memory')}
          </p>
        )}
        <div className="mt-1.5 grid grid-cols-2 gap-3">
          {(['vram_gb', 'ram_gb'] as const).map((name) => (
            <TextField
              key={name}
              {...field(name)}
              describedBy={expert ? undefined : memoryHintId}
              inputMode="decimal"
              machine
            />
          ))}
        </div>
      </fieldset>

      <details
        open={wolOpen}
        onToggle={(event) => setWolOpen(event.currentTarget.open)}
        className="group/wol rounded-xl border border-rail"
      >
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3.5 py-3 font-medium text-ink [&::-webkit-details-marker]:hidden">
          <ChevronIcon size={14} className="text-hay transition-transform group-open/wol:rotate-90" />
          {t('form.wol')} <span className="font-normal text-hay">{t('common.optional')}</span>
        </summary>
        <div className="space-y-4 border-t border-rail px-3.5 pt-3.5 pb-4">
          {!expert && (
            <p className="text-xs text-hay">
              {rich('form.hint.wol', { mode: <span className="font-mono">network_mode: host</span> })}
            </p>
          )}
          <TextField {...field('mac_address')} hint={hint(t('form.hint.mac_address'))} machine />
          <TextField
            {...field('wol_broadcast')}
            optional
            hint={hint(t('form.hint.wol_broadcast'))}
            placeholder="255.255.255.255"
            inputMode="decimal"
            machine
          />
        </div>
      </details>

      {saveError !== null && (
        <p role="alert" className="flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
          <AlertIcon className="mt-0.5 shrink-0" />
          {errorText(saveError, t)}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-rail pt-5">
        {extraActions}
        <div className="ml-auto flex gap-2">
          {onCancel && (
            <button type="button" className={buttonClass.secondary} onClick={onCancel}>
              {t('common.cancel')}
            </button>
          )}
          <button type="submit" className={buttonClass.primary} disabled={saving}>
            {saving ? busyLabel : submitLabel}
          </button>
        </div>
      </div>

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </form>
  )
}

function TestOutcome({ test }: { test: TestState }) {
  const { t, rich } = useI18n()
  if (test.phase === 'idle') return null
  if (test.phase === 'testing') return <p className="text-hay">{t('form.connecting')}</p>
  if (test.phase === 'done' && test.result.ok) {
    return (
      <p className="flex gap-1.5 text-sprout">
        <CheckIcon size={15} className="mt-0.5 shrink-0" />
        <span>
          {rich('form.connected', {
            version: test.result.version ?? '',
            where: <span className="font-mono">{shortHost(test.result.url)}</span>,
          })}
        </span>
      </p>
    )
  }
  const failure = test.phase === 'done' ? describeFailure(test.result, t) : { error: errorText(test.error, t), hint: null }
  const error = failure.error ?? t('form.no_answer')
  const hint = failure.hint
  return (
    <div>
      <p className="flex gap-1.5 text-alarm">
        <AlertIcon size={15} className="mt-0.5 shrink-0" />
        <span className="[overflow-wrap:anywhere]">{error}</span>
      </p>
      {hint && <p className="mt-1 pl-[1.3rem] text-xs text-hay">{hint}</p>}
    </div>
  )
}

interface TextFieldProps {
  id: string
  label: string
  optional?: boolean
  hint?: ReactNode
  /** Other text about the field, such as a hint it shares with another one. */
  describedBy?: string
  placeholder?: string
  value: string
  error?: string
  onChange: (value: string) => void
  onBlur: () => void
  type?: 'text' | 'url'
  inputMode?: 'text' | 'url' | 'decimal'
  required?: boolean
  /** Addresses and identifiers: monospace, no autocorrection or capitals. */
  machine?: boolean
  /** The field a dialog focuses when it opens. */
  focusFirst?: boolean
  children?: ReactNode
}

function TextField({
  id,
  label,
  optional = false,
  hint,
  describedBy: shared,
  placeholder,
  value,
  error,
  onChange,
  onBlur,
  type = 'text',
  inputMode,
  required = false,
  machine = false,
  focusFirst = false,
  children,
}: TextFieldProps) {
  const { t } = useI18n()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const describedBy = [shared, hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined
  return (
    <div>
      <label htmlFor={id} className="font-medium text-ink">
        {label}
        {optional && <span className="font-normal text-hay"> {t('common.optional')}</span>}
      </label>
      {hint && (
        <p id={hintId} className="mt-0.5 text-xs text-hay">
          {hint}
        </p>
      )}
      <input
        id={id}
        type={type}
        inputMode={inputMode}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        required={required}
        aria-invalid={error ? 'true' : 'false'}
        aria-describedby={describedBy}
        autoComplete="off"
        spellCheck={machine ? false : undefined}
        autoCapitalize={machine ? 'none' : undefined}
        autoCorrect={machine ? 'off' : undefined}
        data-autofocus={focusFirst ? '' : undefined}
        className={`${inputClass} mt-1.5 w-full ${machine ? 'font-mono text-[0.8125rem]' : ''}`}
      />
      {error && <ErrorText id={errorId}>{error}</ErrorText>}
      {children}
    </div>
  )
}

interface ColorFieldProps {
  name: string
  value: string
  error?: string
  errorId: string
  onChange: (value: string) => void
}

/** The palette as native radio buttons: arrow keys move between colors. */
function ColorField({ name, value, error, errorId, onChange }: ColorFieldProps) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  return (
    <fieldset aria-describedby={error ? errorId : undefined}>
      <legend className="font-medium text-ink">{t('field.color')}</legend>
      {!expert && <p className="mt-0.5 text-xs text-hay">{t('form.hint.color')}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {PALETTE.map((swatch) => (
          <label
            key={swatch.id}
            className="group/swatch grid size-9 cursor-pointer place-items-center rounded-full ring-ink transition-shadow has-[:checked]:ring-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ember"
          >
            <input
              type="radio"
              name={name}
              value={swatch.id}
              checked={value === swatch.id}
              onChange={() => onChange(swatch.id)}
              className="sr-only"
            />
            <span
              aria-hidden="true"
              className="grid size-7 place-items-center rounded-full"
              style={{ backgroundColor: swatch.hex }}
            >
              <CheckIcon size={15} strokeWidth={2.6} className="hidden text-night group-has-[:checked]/swatch:block" />
            </span>
            <span className="sr-only">{t(`color.${swatch.id}`)}</span>
          </label>
        ))}
      </div>
      {error && <ErrorText id={errorId}>{error}</ErrorText>}
    </fieldset>
  )
}

function ErrorText({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useI18n()
  return (
    <p id={id} className="mt-1.5 flex gap-1.5 text-sm text-alarm">
      <AlertIcon size={15} className="mt-0.5 shrink-0" />
      <span>
        <span className="sr-only">{t('common.error')}</span> {children}
      </span>
    </p>
  )
}
