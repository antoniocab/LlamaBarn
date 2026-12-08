import { useState } from 'react'
import { useI18n } from '../lib/i18n'
import { inputClass } from './ui'

interface NumberFieldProps {
  id: string
  value: number | undefined
  onChange: (value: number | undefined) => void
  min: number
  max: number
  integer?: boolean
  /** Whether clearing the field is allowed; it then reports `undefined`. */
  allowEmpty?: boolean
  placeholder?: string
  describedBy?: string
  className?: string
}

/**
 * A text field for numbers. It keeps what the person types (such as "0.")
 * while reporting each valid value as it appears, and shows the current
 * value again when it loses focus. Decimals show with the language's sign
 * ("0,7" in Spanish); a point or a comma are both understood.
 */
export function NumberField({
  id,
  value,
  onChange,
  min,
  max,
  integer = false,
  allowEmpty = false,
  placeholder,
  describedBy,
  className = '',
}: NumberFieldProps) {
  const { format } = useI18n()
  const [draft, setDraft] = useState<string | null>(null)

  const parse = (text: string): number | undefined | null => {
    const trimmed = text.trim()
    if (trimmed === '') return allowEmpty ? undefined : null
    if (!/^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/.test(trimmed)) return null
    const number = Number(trimmed.replace(',', '.'))
    if (!Number.isFinite(number) || number < min || number > max) return null
    if (integer && !Number.isInteger(number)) return null
    return number
  }

  const invalid = draft !== null && parse(draft) === null
  return (
    <input
      id={id}
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      autoComplete="off"
      spellCheck={false}
      value={draft ?? (value === undefined ? '' : String(value).replace('.', format.decimalSeparator))}
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      onChange={(event) => {
        setDraft(event.target.value)
        const parsed = parse(event.target.value)
        if (parsed !== null) onChange(parsed)
      }}
      onBlur={() => setDraft(null)}
      className={`${inputClass} py-1.5 font-mono text-[0.8125rem] ${className}`}
    />
  )
}
