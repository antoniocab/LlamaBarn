import { useId, type ReactNode } from 'react'
import type { Benchmark, Connection } from '../lib/api'
import { errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { AlertIcon, CloseIcon, GaugeIcon, SpinnerIcon } from './icons'
import { Modal } from './Modal'
import { ColorDot } from './NodeIdentity'
import { buttonClass } from './ui'

interface BenchmarkDialogProps {
  open: boolean
  connection: Connection
  /** The model shown. */
  model: string | null
  /** Its last result, if it has one. */
  result: Benchmark | null
  /** It is being measured now. */
  running: boolean
  /** Why the last attempt failed. */
  error: unknown
  /** Another model is being measured on this server: one at a time. */
  busyElsewhere: boolean
  onRun: () => void
  onClose: () => void
}

/** The last speed measured for a model, and a way to measure it again. */
export function BenchmarkDialog({
  open,
  connection,
  model,
  result,
  running,
  error,
  busyElsewhere,
  onRun,
  onClose,
}: BenchmarkDialogProps) {
  const { t, rich, format } = useI18n()
  const { expert } = useExpertMode()
  const titleId = useId()
  const name = <span className="font-mono [overflow-wrap:anywhere]">{model}</span>
  const announcement =
    model === null
      ? ''
      : running
        ? t('bench.running', { model })
        : result
          ? t('toast.benchmarked', { model, server: connection.name, speed: format.tokensPerSecond(result.gen_tok_s) })
          : ''

  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal">
      <div className="p-6">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 id={titleId} className="text-lg font-semibold text-ink">
              {rich('bench.title', { model: name })}
            </h1>
            <p className="mt-1 flex items-center gap-1.5 text-sm text-hay">
              <ColorDot color={connection.color} size={8} />
              {t('bench.on', { server: connection.name })}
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

        <p role="status" className="sr-only">
          {announcement}
        </p>

        {running ? (
          <div className="mt-6 flex gap-3 rounded-xl border border-rail bg-stall-raised/60 p-4">
            <SpinnerIcon size={18} className="mt-0.5 shrink-0 text-ember" />
            <div>
              <p className="text-ink">{rich('bench.running', { model: name })}</p>
              {!expert && <p className="mt-1 text-sm text-hay">{t('bench.running_help')}</p>}
            </div>
          </div>
        ) : error ? (
          <p role="alert" className="mt-6 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            <span className="[overflow-wrap:anywhere]">
              {t('bench.failed', { model: model ?? '', error: errorText(error, t) })}
            </span>
          </p>
        ) : (
          result && <Result result={result} expert={expert} />
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            className={`${buttonClass.secondary} aria-disabled:cursor-progress aria-disabled:opacity-70`}
            // Measuring stays possible to see but not to start twice.
            aria-disabled={running || busyElsewhere || undefined}
            onClick={running || busyElsewhere ? undefined : onRun}
          >
            {running ? <SpinnerIcon size={15} /> : <GaugeIcon size={15} />}
            {running ? t('bench.busy') : t('bench.again')}
          </button>
          <button type="button" className={buttonClass.primary} onClick={onClose} data-autofocus>
            {t('common.done')}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function Result({ result, expert }: { result: Benchmark; expert: boolean }) {
  const { t, format } = useI18n()
  const [whole, unit] = splitSpeed(format.tokensPerSecond(result.gen_tok_s))
  return (
    <div className="mt-6">
      <dl className="rounded-xl border border-rail bg-stall-raised/60 px-4 py-3.5">
        <dt className="text-sm text-hay">{t('bench.generation')}</dt>
        <dd className="mt-0.5 flex items-baseline gap-1.5">
          <span className="font-mono text-4xl leading-none font-semibold tracking-tight text-ember">{whole}</span>
          <span className="font-mono text-sm text-hay">{unit}</span>
        </dd>
        {!expert && <dd className="mt-2 text-xs text-hay">{t('bench.generation_help')}</dd>}
      </dl>
      <dl className="mt-3 grid gap-x-6 gap-y-3 px-1 sm:grid-cols-2">
        <Metric label={t('bench.prompt')} help={expert ? null : t('bench.prompt_help')}>
          {result.prompt_tok_s === null ? t('bench.not_reported') : format.tokensPerSecond(result.prompt_tok_s)}
        </Metric>
        <Metric label={t('bench.load')} help={expert ? null : t('bench.load_help')}>
          {format.milliseconds(result.load_ms)}
        </Metric>
        <Metric label={t('bench.measured')} help={null} className="sm:col-span-2">
          <time dateTime={result.measured_at}>{format.date(result.measured_at)}</time>
        </Metric>
      </dl>
      <p className="mt-4 px-1 text-xs text-hay">
        {t('bench.method', { count: result.eval_count })}
        {!expert && ` ${t('bench.method_help')}`}
      </p>
    </div>
  )
}

function Metric({
  label,
  help,
  className,
  children,
}: {
  label: string
  help: string | null
  className?: string
  children: ReactNode
}) {
  return (
    <div className={className}>
      <dt className="text-xs text-hay">{label}</dt>
      <dd className="mt-0.5 font-mono text-ink">{children}</dd>
      {help && <dd className="mt-1 text-xs text-hay">{help}</dd>}
    </div>
  )
}

/** "42.3 tok/s" → ["42.3", "tok/s"], so that the number can stand out. */
function splitSpeed(text: string): [string, string] {
  const space = text.lastIndexOf(' ')
  return space === -1 ? [text, ''] : [text.slice(0, space), text.slice(space + 1)]
}
