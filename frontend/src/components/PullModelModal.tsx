import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { formatBytes, formatDuration, formatRate, MODEL_NAME } from '../lib/format'
import { describePullStatus, pullPercent, type PullState, type PullTarget } from '../lib/usePull'
import { AlertIcon, CheckIcon, CloseIcon, DownloadIcon } from './icons'
import { Modal } from './Modal'
import { ColorDot } from './NodeIdentity'
import { buttonClass, inputClass } from './ui'

const EXAMPLES = ['qwen3:8b', 'gemma3:4b', 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M']

interface PullModelModalProps {
  open: boolean
  onClose: () => void
  /** Where a new download goes: the server chosen in the header. */
  target: PullTarget
  pull: PullState
  onStart: (model: string) => void
  onCancel: () => void
  /** Clears a finished download so the form shows again. */
  onReset: () => void
}

export function PullModelModal({ open, onClose, target, pull, onStart, onCancel, onReset }: PullModelModalProps) {
  const titleId = useId()
  const inputId = useId()
  const helpId = useId()
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const body = useRef<HTMLDivElement>(null)

  // Starting, finishing or resetting a download replaces the focused control:
  // put focus on the main action of what shows next.
  const phase = pull.phase
  const lastPhase = useRef(phase)
  useEffect(() => {
    if (phase === lastPhase.current) return
    lastPhase.current = phase
    if (open) body.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  }, [phase, open])

  const trimmed = name.trim()
  const problem = !trimmed
    ? 'Enter the name of a model.'
    : MODEL_NAME.test(trimmed)
      ? null
      : 'Model names have no spaces: letters, digits and . _ - : / only.'
  const running = pull.phase === 'running'
  // A download that started earlier stays with its own server.
  const server = pull.phase === 'idle' ? target : pull.connection

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setTouched(true)
    if (problem || running) return
    onStart(trimmed)
  }

  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal">
      <div ref={body} className="p-6">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 id={titleId} className="text-lg font-semibold text-ink">
              Pull a model to {server.name}
            </h1>
            <p className="mt-1 text-hay">
              Download a model from the Ollama library or from Hugging Face to{' '}
              <span className="inline-flex items-center gap-1.5 text-ink">
                <ColorDot color={server.color} size={8} />
                {server.name}
              </span>
              .
            </p>
          </div>
          <button type="button" className={`${buttonClass.icon} -mt-1 -mr-2`} onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>

        {pull.phase === 'idle' ? (
          <form onSubmit={submit} className="mt-5" noValidate>
            <label htmlFor={inputId} className="font-medium text-ink">
              Model name
            </label>
            <div className="mt-2 flex gap-2">
              <input
                id={inputId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="qwen3:8b"
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                aria-invalid={(touched && Boolean(problem)) || undefined}
                aria-describedby={helpId}
                className={`${inputClass} min-w-0 flex-1 font-mono text-[0.8125rem]`}
                data-autofocus
              />
              <button type="submit" className={buttonClass.primary}>
                <DownloadIcon />
                Pull
              </button>
            </div>
            <div id={helpId} className="mt-2 text-xs">
              {touched && problem ? (
                <p className="text-alarm">{problem}</p>
              ) : (
                <p className="text-hay">
                  Add a tag to choose a size or quantization; without one Ollama pulls{' '}
                  <span className="font-mono">latest</span>.
                </p>
              )}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-hay">Try</span>
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => {
                    setName(example)
                    setTouched(false)
                  }}
                  className="rounded-md border border-rail-strong px-2 py-1 font-mono text-ink hover:border-hay-dim"
                >
                  {example}
                </button>
              ))}
            </div>
          </form>
        ) : (
          <PullProgress
            pull={pull}
            onCancel={onCancel}
            onReset={() => {
              if (pull.phase === 'success') setName('')
              setTouched(false)
              onReset()
            }}
            onClose={onClose}
          />
        )}
      </div>
    </Modal>
  )
}

interface PullProgressProps {
  pull: Exclude<PullState, { phase: 'idle' }>
  onCancel: () => void
  onReset: () => void
  onClose: () => void
}

function PullProgress({ pull, onCancel, onReset, onClose }: PullProgressProps) {
  const percent = pullPercent(pull)

  if (pull.phase === 'running') {
    const remaining = pull.rate && pull.total > 0 ? (pull.total - pull.completed) / pull.rate : null
    return (
      <div className="mt-5">
        <div className="flex items-baseline gap-3">
          <p className="min-w-0 flex-1 font-mono text-ink [overflow-wrap:anywhere]">{pull.model}</p>
          {percent !== null && <span className="font-mono text-ember">{Math.floor(percent)}%</span>}
        </div>
        <progress
          className="bar mt-2.5"
          aria-label={`Download progress for ${pull.model} to ${pull.connection.name}`}
          max={100}
          value={percent ?? undefined}
        />
        <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-hay">
          <span>
            {describePullStatus(pull.status)}
            {pull.total > 0 && (
              <span className="font-mono">
                {' '}
                {formatBytes(pull.completed)} of {formatBytes(pull.total)}
              </span>
            )}
          </span>
          {pull.rate !== null && pull.total > 0 && (
            <span className="font-mono">
              {remaining !== null && remaining > 0
                ? `about ${formatDuration(remaining)} left at ${formatRate(pull.rate)}`
                : formatRate(pull.rate)}
            </span>
          )}
        </div>
        <p className="mt-5 text-xs text-hay">
          The download keeps going if you close this window. Leaving or reloading the page stops it.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className={buttonClass.secondary} onClick={onCancel}>
            Cancel download
          </button>
          <button type="button" className={buttonClass.primary} onClick={onClose} data-autofocus>
            Hide
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="mt-5">
      {pull.phase === 'success' ? (
        <p role="status" className="flex gap-2 rounded-lg border border-sprout/30 bg-sprout/10 p-3 text-ink">
          <CheckIcon className="mt-0.5 shrink-0 text-sprout" />
          <span>
            <span className="font-mono [overflow-wrap:anywhere]">{pull.model}</span> is ready to use on{' '}
            {pull.connection.name}.
          </span>
        </p>
      ) : pull.phase === 'cancelled' ? (
        <p role="status" className="rounded-lg border border-rail-strong bg-stall-raised p-3 text-hay">
          Download of <span className="font-mono text-ink [overflow-wrap:anywhere]">{pull.model}</span> to{' '}
          {pull.connection.name} cancelled. Pulling it again resumes from the parts already downloaded.
        </p>
      ) : (
        <div role="alert" className="flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-[#ffc2c8]">
          <AlertIcon className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p>
              Couldn’t pull <span className="font-mono [overflow-wrap:anywhere]">{pull.model}</span> to{' '}
              {pull.connection.name}.
            </p>
            <p className="mt-1 text-sm [overflow-wrap:anywhere]">{pull.message}</p>
          </div>
        </div>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className={buttonClass.secondary} onClick={onReset}>
          Pull another model
        </button>
        <button type="button" className={buttonClass.primary} onClick={onClose} data-autofocus>
          Done
        </button>
      </div>
    </div>
  )
}
