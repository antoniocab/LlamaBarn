import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ApiError, api, type Connection, type ConnectionInput, type TestResult } from '../lib/api'
import {
  FIELDS,
  PALETTE,
  checkUrl,
  defaultColor,
  shortHost,
  toInput,
  validateConnection,
  type ConnectionValues,
  type Field,
  type FieldErrors,
} from '../lib/connections'
import { AlertIcon, CheckIcon, ChevronIcon } from './icons'
import { buttonClass, errorMessage, inputClass } from './ui'

type TestState =
  | { phase: 'idle' }
  | { phase: 'testing' }
  | { phase: 'done'; result: TestResult }
  | { phase: 'error'; message: string }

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

function initialValues(connections: Connection[], editing?: Connection): ConnectionValues {
  return {
    name: editing?.name ?? '',
    url: editing?.url ?? '',
    color: editing ? (editing.color ?? '') : defaultColor(connections),
    chat_url: editing?.chat_url ?? '',
    mac_address: editing?.mac_address ?? '',
    wol_broadcast: editing?.wol_broadcast ?? '',
  }
}

const LABELS: Record<Field, string> = {
  name: 'Name',
  url: 'Ollama URL',
  color: 'Accent color',
  chat_url: 'Chat URL',
  mac_address: 'MAC address',
  wol_broadcast: 'Broadcast address',
}

function without(errors: FieldErrors, field: Field): FieldErrors {
  const next = { ...errors }
  delete next[field]
  return next
}

/**
 * Name, URL, color, chat link and Wake-on-LAN details of one Ollama server.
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
  const base = useId()
  const idOf = (field: Field) => `${base}-${field}`
  const [values, setValues] = useState(() => initialValues(connections, editing))
  const [errors, setErrors] = useState<FieldErrors>({})
  const edited = useRef(new Set<Field>())
  // A field to focus after the next render (the Wake-on-LAN section may have to open first).
  const focusTarget = useRef<Field | null>(null)
  const [wolOpen, setWolOpen] = useState(Boolean(editing?.mac_address || editing?.wol_broadcast))
  const [test, setTest] = useState<TestState>({ phase: 'idle' })
  const testRound = useRef(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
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

  const blur = (field: Field) => {
    if (!edited.current.has(field)) return
    const message = findProblems(values)[field]
    if (!message) return
    setErrors((current) => ({ ...current, [field]: message }))
    // One message, a moment after the screen reader has announced the next field.
    window.clearTimeout(announceTimer.current)
    announceTimer.current = window.setTimeout(() => setAnnouncement(`${LABELS[field]}: ${message}`), 500)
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
      const result = await api.testConnection(values.url.trim())
      if (round === testRound.current) setTest({ phase: 'done', result })
    } catch (error) {
      if (round !== testRound.current) return
      const urlProblem = error instanceof ApiError ? error.fields.url : undefined
      if (urlProblem) {
        focusTarget.current = 'url'
        setTest({ phase: 'idle' })
        setErrors((current) => ({ ...current, url: urlProblem }))
      } else {
        setTest({ phase: 'error', message: errorMessage(error) })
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
      if (error instanceof ApiError && Object.keys(error.fields).length > 0) showProblems(error.fields as FieldErrors)
      else setSaveError(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const field = (name: Field) => ({
    id: idOf(name),
    value: values[name],
    error: errors[name],
    onChange: (value: string) => change(name, value),
    onBlur: () => blur(name),
  })

  return (
    <form noValidate onSubmit={submit} className="space-y-5">
      <TextField
        {...field('name')}
        label={LABELS.name}
        hint="How LlamaBarn shows this server, such as GPU Server."
        required
        focusFirst={focusFirst}
      />

      <TextField
        {...field('url')}
        label={LABELS.url}
        hint="Where Ollama listens, starting with http:// or https://. Its default port is 11434."
        type="url"
        required
        machine
      >
        {suggestedUrl && !values.url.trim() && (
          <button
            type="button"
            className="mt-1.5 text-sm text-ember underline-offset-4 hover:underline"
            onClick={() => change('url', suggestedUrl)}
          >
            Use <span className="font-mono">{suggestedUrl}</span>
          </button>
        )}
        <div className="mt-2.5 flex flex-wrap items-start gap-x-3 gap-y-2">
          <button
            type="button"
            className={`${buttonClass.secondary} py-1.5`}
            onClick={runTest}
            disabled={test.phase === 'testing'}
          >
            {test.phase === 'testing' ? 'Testing…' : 'Test Connection'}
          </button>
          <div role="status" className="min-w-0 flex-1 basis-60 pt-1.5 text-sm">
            <TestOutcome test={test} />
          </div>
        </div>
      </TextField>

      <ColorField
        name={idOf('color')}
        value={values.color}
        error={errors.color}
        errorId={`${idOf('color')}-error`}
        onChange={(value) => change('color', value)}
      />

      <TextField
        {...field('chat_url')}
        label={LABELS.chat_url}
        optional
        hint={
          <>
            A chat app for this server’s models, such as Open WebUI. <span className="font-mono">{'{model}'}</span>{' '}
            becomes the model’s name, e.g.{' '}
            <span className="font-mono [overflow-wrap:anywhere]">{'http://192.168.1.50:3000/?models={model}'}</span>
          </>
        }
        type="url"
        machine
      />

      <details
        open={wolOpen}
        onToggle={(event) => setWolOpen(event.currentTarget.open)}
        className="group/wol rounded-xl border border-rail"
      >
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl px-3.5 py-3 font-medium text-ink [&::-webkit-details-marker]:hidden">
          <ChevronIcon size={14} className="text-hay transition-transform group-open/wol:rotate-90" />
          Wake-on-LAN <span className="font-normal text-hay">(Optional)</span>
        </summary>
        <div className="space-y-4 border-t border-rail px-3.5 pt-3.5 pb-4">
          <p className="text-xs text-hay">
            Lets LlamaBarn switch this machine on. Wake-on-LAN has to be enabled in its firmware and network settings,
            and LlamaBarn has to be on the same network; in Docker, that takes{' '}
            <span className="font-mono">network_mode: host</span>.
          </p>
          <TextField
            {...field('mac_address')}
            label={LABELS.mac_address}
            hint="Of the machine’s network card, like AA:BB:CC:DD:EE:FF."
            machine
          />
          <TextField
            {...field('wol_broadcast')}
            label={LABELS.wol_broadcast}
            optional
            hint="Your network’s broadcast address, like 192.168.1.255. Leave it empty to use 255.255.255.255."
            inputMode="decimal"
            machine
          />
        </div>
      </details>

      {saveError && (
        <p role="alert" className="flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
          <AlertIcon className="mt-0.5 shrink-0" />
          {saveError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-rail pt-5">
        {extraActions}
        <div className="ml-auto flex gap-2">
          {onCancel && (
            <button type="button" className={buttonClass.secondary} onClick={onCancel}>
              Cancel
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
  if (test.phase === 'idle') return null
  if (test.phase === 'testing') return <p className="text-hay">Connecting…</p>
  if (test.phase === 'done' && test.result.ok) {
    return (
      <p className="flex gap-1.5 text-sprout">
        <CheckIcon size={15} className="mt-0.5 shrink-0" />
        <span>
          Connected to Ollama {test.result.version} at <span className="font-mono">{shortHost(test.result.url)}</span>
        </span>
      </p>
    )
  }
  const error = test.phase === 'done' ? (test.result.error ?? 'Ollama didn’t answer.') : test.message
  const hint = test.phase === 'done' ? test.result.hint : null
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
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined
  return (
    <div>
      <label htmlFor={id} className="font-medium text-ink">
        {label}
        {optional && <span className="font-normal text-hay"> (optional)</span>}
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
  return (
    <fieldset aria-describedby={error ? errorId : undefined}>
      <legend className="font-medium text-ink">{LABELS.color}</legend>
      <p className="mt-0.5 text-xs text-hay">Marks this server in the server menu and along the top of the page.</p>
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
            <span className="sr-only">{swatch.label}</span>
          </label>
        ))}
      </div>
      {error && <ErrorText id={errorId}>{error}</ErrorText>}
    </fieldset>
  )
}

function ErrorText({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 flex gap-1.5 text-sm text-alarm">
      <AlertIcon size={15} className="mt-0.5 shrink-0" />
      <span>
        <span className="sr-only">Error:</span> {children}
      </span>
    </p>
  )
}
