import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { api, type ImportResult, type SkippedConnection } from '../lib/api'
import { errorText, problemText } from '../lib/errors'
import { isTextKey, useI18n, type TextKey } from '../lib/i18n'
import { AlertIcon, CheckIcon } from './icons'
import { Modal } from './Modal'
import { buttonClass } from './ui'

/** An export is a few kilobytes; anything far bigger is the wrong file. */
const MAX_FILE_BYTES = 1_000_000

export interface ConnectionImportHandle {
  /** Ask for a file, then import it and show what happened. */
  choose: () => void
}

type Outcome =
  | { phase: 'importing' }
  | { phase: 'done'; result: ImportResult }
  | { phase: 'failed'; error: unknown }

interface ConnectionImportProps {
  ref?: Ref<ConnectionImportHandle>
  /** The API saved the file's servers; `connections` is the whole list now. */
  onImported?: (result: ImportResult) => void
  /** The summary was closed. */
  onClosed?: (result: ImportResult | null) => void
}

class ImportFileError extends Error {
  readonly key: TextKey

  constructor(key: TextKey) {
    super(key)
    this.key = key
  }
}

/** The connections in an export file, or in a copy of connections.json. */
async function readEntries(file: File): Promise<unknown[]> {
  if (file.size > MAX_FILE_BYTES) throw new ImportFileError('import.too_large')
  let data: unknown
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw new ImportFileError('import.not_json')
  }
  const entries = Array.isArray(data)
    ? data
    : typeof data === 'object' && data !== null
      ? (data as { connections?: unknown }).connections
      : undefined
  if (!Array.isArray(entries)) throw new ImportFileError('import.no_list')
  return entries
}

/**
 * Importing servers from a file: a hidden file field, and a dialog with the
 * outcome. Opened from any button with `choose()`.
 */
export function ConnectionImport({ ref, onImported, onClosed }: ConnectionImportProps) {
  const { t } = useI18n()
  const titleId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [open, setOpen] = useState(false)

  useImperativeHandle(
    ref,
    () => ({
      choose: () => {
        if (!input.current) return
        input.current.value = ''
        input.current.click()
      },
    }),
    [],
  )

  const run = async (file: File) => {
    setOutcome({ phase: 'importing' })
    setOpen(true)
    try {
      const result = await api.importConnections(await readEntries(file))
      setOutcome({ phase: 'done', result })
      if (result.imported.length > 0) onImported?.(result)
    } catch (error) {
      setOutcome({ phase: 'failed', error })
    }
  }

  // Called by the button, then again by the dialog as it closes: act once.
  const close = () => {
    if (!open) return
    setOpen(false)
    onClosed?.(outcome?.phase === 'done' ? outcome.result : null)
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        data-testid="import-file"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void run(file)
        }}
      />
      <Modal open={open} onClose={close} labelledBy={titleId} className="modal">
        <div className="p-6">
          <h1 id={titleId} className="text-lg font-semibold text-ink">
            {t('import.title')}
          </h1>
          <div className="mt-3">
            {outcome?.phase === 'importing' && (
              <p role="status" className="text-hay">
                {t('import.busy')}
              </p>
            )}
            {outcome?.phase === 'failed' && (
              <p role="alert" className="flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-[#ffc2c8]">
                <AlertIcon className="mt-0.5 shrink-0" />
                {outcome.error instanceof ImportFileError ? t(outcome.error.key) : errorText(outcome.error, t)}
              </p>
            )}
            {outcome?.phase === 'done' && <ImportSummary result={outcome.result} />}
          </div>
          <div className="mt-6 flex justify-end">
            <button type="button" className={buttonClass.primary} onClick={close} data-autofocus>
              {t('common.done')}
            </button>
          </div>
        </div>
      </Modal>
    </>
  )
}

function ImportSummary({ result }: { result: ImportResult }) {
  const { t } = useI18n()
  const imported = result.imported.length
  const skipped = result.skipped.length
  return (
    <div role="status" className="space-y-3">
      <p className={`flex gap-2 ${imported ? 'text-ink' : 'text-hay'}`}>
        {imported > 0 && <CheckIcon className="mt-0.5 shrink-0 text-sprout" />}
        {imported > 0 ? t('import.imported', { count: imported }) : t('import.none')}
      </p>
      {skipped > 0 && (
        <div>
          <p className="text-hay">{t('import.skipped', { count: skipped })}</p>
          <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto rounded-lg border border-rail p-3 text-sm">
            {result.skipped.map((entry) => (
              <SkippedEntry key={entry.index} entry={entry} />
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function SkippedEntry({ entry }: { entry: SkippedConnection }) {
  const { t } = useI18n()
  const label = entry.name ? t('import.name', { name: entry.name }) : t('import.entry', { number: entry.index + 1 })
  const fields = Object.keys({ ...entry.errors, ...entry.error_codes })
  return (
    <li>
      <p>
        <span className="font-medium text-ink [overflow-wrap:anywhere]">{label}</span>{' '}
        <span className="text-hay">({t(entry.reason === 'duplicate' ? 'import.reason.duplicate' : 'import.reason.invalid')})</span>
      </p>
      {fields.length > 0 ? (
        <ul className="mt-0.5 text-xs text-hay">
          {fields.map((field) => {
            const key = `field.${field}`
            const problem = entry.error_codes[field] ?? { code: '', message: entry.errors[field] }
            return (
              <li key={field}>
                {t('import.field', {
                  field: isTextKey(key) ? t(key) : field,
                  problem: problemText({ message: entry.errors[field], ...problem }, t),
                })}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-xs text-hay">{t('import.not_object')}</p>
      )}
    </li>
  )
}
