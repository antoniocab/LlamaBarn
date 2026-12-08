import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { api, type Connection, type LocalModel } from '../lib/api'
import { errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { MODEL_NAME, sameModel, suggestCopyName } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { AlertIcon, CloseIcon, DuplicateIcon } from './icons'
import { Modal } from './Modal'
import { ColorDot } from './NodeIdentity'
import { buttonClass, inputClass } from './ui'

export interface DuplicateTarget {
  model: LocalModel
  /** Changes on every opening, so the form starts fresh. */
  session: number
}

interface DuplicateModelDialogProps {
  open: boolean
  /** The server the model is on. */
  connection: Connection
  target: DuplicateTarget | null
  /** Installed models: a free name is suggested, and replacing one is warned about. */
  existing: LocalModel[]
  /** Names of the models loaded in memory. */
  loaded: ReadonlySet<string>
  onClose: () => void
  /** Ollama saved `source` as `copy` too. */
  onDuplicated: (source: string, copy: string) => void
}

/** Save a model under a second name, to configure the copy and keep the original. */
export function DuplicateModelDialog({
  open,
  connection,
  target,
  existing,
  loaded,
  onClose,
  onDuplicated,
}: DuplicateModelDialogProps) {
  const titleId = useId()
  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal">
      {target && (
        <DuplicateForm
          key={target.session}
          titleId={titleId}
          connection={connection}
          model={target.model}
          existing={existing}
          loaded={loaded}
          onClose={onClose}
          onDuplicated={onDuplicated}
        />
      )}
    </Modal>
  )
}

interface DuplicateFormProps {
  titleId: string
  connection: Connection
  model: LocalModel
  existing: LocalModel[]
  loaded: ReadonlySet<string>
  onClose: () => void
  onDuplicated: (source: string, copy: string) => void
}

function DuplicateForm({ titleId, connection, model, existing, loaded, onClose, onDuplicated }: DuplicateFormProps) {
  const { t, rich } = useI18n()
  const { expert } = useExpertMode()
  const inputId = useId()
  const helpId = useId()
  const [name, setName] = useState(() =>
    suggestCopyName(
      model.name,
      existing.map((other) => other.name),
    ),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const trimmed = name.trim()
  const problem = !trimmed
    ? t('duplicate.name_required')
    : !MODEL_NAME.test(trimmed)
      ? t('tuner.name_invalid')
      : sameModel(trimmed, model.name)
        ? t('duplicate.same')
        : null
  const replaces = problem === null && existing.some((other) => sameModel(other.name, trimmed))
  const replacesLoaded = replaces && [...loaded].some((other) => sameModel(other, trimmed))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (problem !== null || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.copy(connection.id, model.name, trimmed)
      onDuplicated(model.name, trimmed)
    } catch (caught) {
      setError(caught)
      setBusy(false)
    }
  }

  const source = <span className="font-mono text-ink [overflow-wrap:anywhere]">{model.name}</span>
  return (
    <div className="p-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 id={titleId} className="text-lg font-semibold text-ink">
            {rich('duplicate.title', { model: <span className="font-mono [overflow-wrap:anywhere]">{model.name}</span> })}
          </h1>
          <p className="mt-1 text-hay">
            {rich('duplicate.intro', {
              model: source,
              server: (
                <span className="inline-flex items-center gap-1.5 text-ink">
                  <ColorDot color={connection.color} size={8} />
                  {connection.name}
                </span>
              ),
            })}
          </p>
        </div>
        <button
          type="button"
          className={`${buttonClass.icon} -mt-1 -mr-2`}
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <CloseIcon />
        </button>
      </div>

      {!expert && (
        <p className="mt-4 rounded-lg border border-rail bg-stall-raised/60 px-3 py-2.5 text-sm text-hay">
          {t('duplicate.explain')}
        </p>
      )}

      <form onSubmit={(event) => void submit(event)} className="mt-5" noValidate>
        <label htmlFor={inputId} className="font-medium text-ink">
          {t('duplicate.name')}
        </label>
        <input
          id={inputId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          aria-invalid={problem !== null || undefined}
          aria-describedby={problem !== null || replaces ? helpId : undefined}
          className={`${inputClass} mt-2 w-full font-mono text-[0.8125rem]`}
          data-autofocus
        />
        <div id={helpId} className="mt-2 text-xs empty:hidden">
          {problem !== null ? (
            <p className="text-alarm">{problem}</p>
          ) : (
            replaces && (
              <Warning>
                {rich('duplicate.exists', { model: <span className="font-mono">{trimmed}</span> })}
                {replacesLoaded && ` ${t('duplicate.exists_loaded')}`}
              </Warning>
            )
          )}
        </div>

        {error !== null && (
          <p role="alert" className="mt-4 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            {errorText(error, t)}
          </p>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className={buttonClass.secondary} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className={buttonClass.primary} disabled={problem !== null || busy}>
            <DuplicateIcon />
            {busy ? t('duplicate.busy') : replaces ? t('tuner.replace') : t('duplicate.submit')}
          </button>
        </div>
      </form>
    </div>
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
