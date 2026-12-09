import { useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { Benchmark, KeepAlive, LocalModel } from '../lib/api'
import { chatLink } from '../lib/connections'
import { sameModel } from '../lib/format'
import { useI18n } from '../lib/i18n'
import {
  ArrowDownIcon,
  DownloadIcon,
  DuplicateIcon,
  ExternalIcon,
  FadersIcon,
  GaugeIcon,
  LoadIcon,
  SearchIcon,
  SpinnerIcon,
  TrashIcon,
} from './icons'
import { LearnMore } from './LearnMore'
import { buttonClass, inputClass } from './ui'

type SortKey = 'name' | 'params' | 'size' | 'modified'
type Direction = 'ascending' | 'descending'
interface Sort {
  key: SortKey
  direction: Direction
}

/** "8.2B" → 8.2e9, "137M" → 1.37e8 */
function parameterCount(value: string | null): number {
  const match = value?.match(/^([\d.]+)\s*([KMBT])?/i)
  if (!match) return -1
  const scale: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }
  return Number(match[1]) * (scale[(match[2] ?? '').toUpperCase()] ?? 1)
}

const COLUMN = {
  name: 'models.col.name',
  params: 'models.col.params',
  size: 'models.col.size',
  modified: 'models.col.modified',
} as const satisfies Record<SortKey, string>

/** The choices for how long a model loaded from here stays in memory. */
export const KEEP_ALIVE_CHOICES: { value: KeepAlive; minutes?: number; hours?: number }[] = [
  { value: '5m', minutes: 5 },
  { value: '30m', minutes: 30 },
  { value: '1h', hours: 1 },
  { value: -1 },
]

interface ModelTableProps {
  models: LocalModel[] | null
  totalSize: number
  /** Why the list couldn't be read, in words for people. */
  error: string | null
  /** Names of the models loaded in memory. */
  loaded: ReadonlySet<string>
  /** Names of the models being loaded from here. */
  loading?: ReadonlySet<string>
  /** A model to draw attention to, such as one just saved or pulled. */
  highlight: string | null
  /** The server's chat app, with {model} where the model name goes. */
  chatUrl: string | null
  /** False until the server answers: nothing can be pulled to it before. */
  canPull: boolean
  /** The last benchmark of each model on this server. */
  benchmarks?: readonly Benchmark[]
  /** The model being benchmarked now: one at a time per server. */
  benchmarking?: string | null
  onConfigure: (model: LocalModel) => void
  /** Save the model under another name too. */
  onDuplicate?: (model: LocalModel) => void
  onDelete: (model: LocalModel) => void
  onLoad?: (name: string, keepAlive: KeepAlive) => void
  onBenchmark?: (name: string) => void
  /** Show a model's last benchmark. */
  onShowBenchmark?: (name: string) => void
  onPull: () => void
  onRetry: () => void
}

const NONE: ReadonlySet<string> = new Set()
const NO_BENCHMARKS: readonly Benchmark[] = []

export function ModelTable({
  models,
  totalSize,
  error,
  loaded,
  loading = NONE,
  highlight,
  chatUrl,
  canPull,
  benchmarks = NO_BENCHMARKS,
  benchmarking = null,
  onConfigure,
  onDuplicate,
  onDelete,
  onLoad,
  onBenchmark,
  onShowBenchmark,
  onPull,
  onRetry,
}: ModelTableProps) {
  const { t, rich, format, locale } = useI18n()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>({ key: 'modified', direction: 'descending' })
  const [announcement, setAnnouncement] = useState('')
  const captionId = useId()

  const rows = useMemo(() => {
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
    const compare: Record<SortKey, (a: LocalModel, b: LocalModel) => number> = {
      name: (a, b) => collator.compare(a.name, b.name),
      params: (a, b) => parameterCount(a.parameter_size) - parameterCount(b.parameter_size),
      size: (a, b) => a.size - b.size,
      modified: (a, b) => (Date.parse(a.modified_at ?? '') || 0) - (Date.parse(b.modified_at ?? '') || 0),
    }
    const needle = query.trim().toLowerCase()
    const matching = (models ?? []).filter(
      (model) => !needle || model.name.toLowerCase().includes(needle) || model.family?.toLowerCase().includes(needle),
    )
    const factor = sort.direction === 'ascending' ? 1 : -1
    return matching.sort((a, b) => factor * compare[sort.key](a, b))
  }, [models, query, sort, locale])

  const sortBy = (key: SortKey) => {
    // A new column starts ascending; the same column toggles.
    const direction: Direction = sort.key === key && sort.direction === 'ascending' ? 'descending' : 'ascending'
    setSort({ key, direction })
    setAnnouncement(
      t('models.sorted', {
        column: t(COLUMN[key]),
        direction: t(direction === 'ascending' ? 'models.ascending' : 'models.descending'),
      }),
    )
  }

  const header = (key: SortKey, align: 'left' | 'right' = 'left') => {
    const active = sort.key === key
    return (
      <th
        scope="col"
        aria-sort={active ? sort.direction : undefined}
        className={`p-0 font-medium ${align === 'right' ? 'text-right' : 'text-left'}`}
      >
        <button
          type="button"
          onClick={() => sortBy(key)}
          className={`group inline-flex min-h-9 w-full items-center gap-1.5 px-3 hover:text-ink ${
            align === 'right' ? 'justify-end' : ''
          } ${active ? 'text-ink' : ''}`}
        >
          {t(COLUMN[key])}
          <ArrowDownIcon
            size={13}
            className={
              active
                ? `text-ember ${sort.direction === 'ascending' ? 'rotate-180' : ''}`
                : 'opacity-0 group-hover:opacity-50'
            }
          />
        </button>
      </th>
    )
  }

  return (
    <section aria-labelledby="models-title" className="pt-10">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex items-baseline gap-x-4">
          <h2 id="models-title" tabIndex={-1} className="text-base font-semibold text-ink focus:outline-none">
            {t('models.title')}
          </h2>
          {models && models.length > 0 && (
            <p className="text-sm text-hay">
              {rich('models.summary', {
                count: models.length,
                number: <span className="font-mono text-ink">{format.number(models.length)}</span>,
                size: <span className="font-mono text-ink">{format.bytes(totalSize)}</span>,
              })}
            </p>
          )}
        </div>
        <div className="ml-auto flex w-full items-center gap-2 sm:w-auto">
          <div className="relative flex-1 sm:w-64 sm:flex-none">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-hay-dim" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('models.search')}
              aria-label={t('models.search_label')}
              className={`${inputClass} w-full py-1.5 pl-9`}
            />
          </div>
          <button type="button" className={buttonClass.primary} onClick={onPull} disabled={!canPull}>
            <DownloadIcon />
            {t('models.pull')}
          </button>
        </div>
      </div>

      {error && !models ? (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-rail-strong px-4 py-5 text-hay">
          <p className="min-w-0 flex-1">{t('models.list_error', { error })}</p>
          <button type="button" className={buttonClass.secondary} onClick={onRetry}>
            {t('common.try_again')}
          </button>
        </div>
      ) : models && models.length === 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-rail-strong px-4 py-6 text-hay">
          <p className="min-w-0 flex-1">{t('models.empty')}</p>
          <button type="button" className={buttonClass.primary} onClick={onPull}>
            <DownloadIcon />
            {t('models.pull')}
          </button>
        </div>
      ) : (
        <div
          role="region"
          aria-labelledby={captionId}
          tabIndex={0}
          className="relative mt-3 overflow-x-auto rounded-xl border border-rail bg-stall"
        >
          <table className="w-full min-w-[54rem] border-collapse text-sm">
            <caption id={captionId} className="sr-only">
              {t('models.caption')}
            </caption>
            <thead className="text-xs text-hay">
              <tr className="border-b border-rail">
                {header('name')}
                <th scope="col" className="px-3 text-left font-medium">
                  {t('models.col.family')}
                </th>
                {header('params')}
                <th scope="col" className="px-3 text-left font-medium">
                  {t('models.col.quantization')}
                </th>
                {header('size', 'right')}
                {header('modified')}
                <th scope="col" className="px-3 text-right font-medium">
                  <span className="sr-only">{t('models.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!models ? (
                <tr>
                  <td colSpan={7} className="px-3 py-1">
                    <span className="sr-only">{t('models.loading')}</span>
                    {[0, 1, 2].map((bar) => (
                      <div key={bar} aria-hidden="true" className="py-3">
                        <div className="h-4 w-2/3 animate-pulse rounded bg-stall-raised" />
                      </div>
                    ))}
                  </td>
                </tr>
              ) : (
                rows.map((model) => (
                  <ModelRow
                    key={model.name}
                    model={model}
                    inMemory={[...loaded].some((other) => sameModel(other, model.name))}
                    loading={loading.has(model.name)}
                    highlighted={highlight !== null && sameModel(model.name, highlight)}
                    chat={chatLink(chatUrl, model.name)}
                    benchmark={benchmarks.find((result) => sameModel(result.model, model.name)) ?? null}
                    benchmarking={benchmarking}
                    onConfigure={onConfigure}
                    onDuplicate={onDuplicate}
                    onDelete={onDelete}
                    onLoad={onLoad}
                    onBenchmark={onBenchmark}
                    onShowBenchmark={onShowBenchmark}
                  />
                ))
              )}
              {models && models.length > 0 && rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-hay">
                    {t('models.no_match', { query: query.trim() })}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {models && models.length > 0 && (
        <LearnMore className="mt-3" summary={t('models.learn')} text={t('learn.quantization')} />
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </section>
  )
}

interface ModelRowProps {
  model: LocalModel
  inMemory: boolean
  loading: boolean
  highlighted: boolean
  /** Link to chat with this model, when the server has a chat app. */
  chat: string | null
  benchmark: Benchmark | null
  benchmarking: string | null
  onConfigure: (model: LocalModel) => void
  onDuplicate?: (model: LocalModel) => void
  onDelete: (model: LocalModel) => void
  onLoad?: (name: string, keepAlive: KeepAlive) => void
  onBenchmark?: (name: string) => void
  onShowBenchmark?: (name: string) => void
}

function ModelRow({
  model,
  inMemory,
  loading,
  highlighted,
  chat,
  benchmark,
  benchmarking,
  onConfigure,
  onDuplicate,
  onDelete,
  onLoad,
  onBenchmark,
  onShowBenchmark,
}: ModelRowProps) {
  const { t, format } = useI18n()
  // Cloud models run elsewhere: there is nothing to load or measure here.
  const canLoad = Boolean(onLoad) && !model.remote_host && (!inMemory || loading)
  const canBenchmark = Boolean(onBenchmark) && !model.remote_host
  const measuring = benchmarking !== null && sameModel(benchmarking, model.name)
  const chatLabel = t('models.open_chat_label', { model: model.name })
  const duplicateLabel = t('models.duplicate_label', { model: model.name })
  const benchmarkLabel = measuring
    ? t('bench.busy_label', { model: model.name })
    : t('bench.label', { model: model.name })
  const deleteLabel = t('models.delete_label', { model: model.name })
  return (
    <tr className={`border-t border-rail align-middle first:border-t-0 hover:bg-stall-raised/60 ${highlighted ? 'row-new' : ''}`}>
      <th scope="row" className="px-3 py-2.5 text-left font-normal">
        <span className="font-mono text-[0.8125rem] text-ink [overflow-wrap:anywhere]">{model.name}</span>
        {inMemory && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-md bg-ember/12 px-1.5 py-0.5 align-[1px] text-[0.6875rem] font-medium whitespace-nowrap text-ember">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-ember" />
            {t('models.in_memory')}
          </span>
        )}
        {model.remote_host && (
          <span className="ml-2 rounded-md bg-steel/25 px-1.5 py-0.5 align-[1px] text-[0.6875rem] font-medium whitespace-nowrap text-hay">
            {t('models.cloud')}
          </span>
        )}
        {benchmark && (
          <button
            type="button"
            onClick={onShowBenchmark ? () => onShowBenchmark(model.name) : undefined}
            disabled={!onShowBenchmark}
            aria-label={t('models.benchmark_badge', {
              model: model.name,
              speed: format.tokensPerSecond(benchmark.gen_tok_s),
              age: format.age(benchmark.measured_at),
            })}
            title={format.date(benchmark.measured_at)}
            className="ml-2 inline-flex items-center gap-1 rounded-md border border-rail-strong px-1.5 py-0.5 align-[1px] font-mono text-[0.6875rem] whitespace-nowrap text-hay transition-colors hover:border-hay-dim hover:text-ink disabled:hover:border-rail-strong"
          >
            <GaugeIcon size={11} />
            {format.tokensPerSecond(benchmark.gen_tok_s)}
          </button>
        )}
      </th>
      <td className="px-3 py-2.5 whitespace-nowrap text-hay">{model.family ?? '—'}</td>
      <td className="px-3 py-2.5 font-mono text-[0.8125rem] text-ink">{model.parameter_size ?? '—'}</td>
      <td className="px-3 py-2.5">
        {model.quantization_level ? (
          <span className="rounded-md border border-rail-strong px-1.5 py-0.5 font-mono text-xs text-ink">
            {model.quantization_level}
          </span>
        ) : (
          <span className="text-hay">—</span>
        )}
      </td>
      <td className="px-3 py-2.5 text-right font-mono text-[0.8125rem] whitespace-nowrap text-ink">
        {format.bytes(model.size)}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-hay">
        <time dateTime={model.modified_at ?? undefined} title={format.date(model.modified_at)}>
          {format.age(model.modified_at)}
        </time>
      </td>
      <td className="px-2 py-1.5">
        {/* Six names would leave the model's own name no room: only Configure,
            the main action, shows its name (on wide screens). The others show
            theirs on hover. */}
        <div className="flex justify-end gap-0.5">
          {canLoad && onLoad && <LoadMenu model={model.name} loading={loading} onLoad={onLoad} />}
          {chat && (
            <a
              href={chat}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClass.quiet}
              aria-label={chatLabel}
              title={chatLabel}
            >
              <ExternalIcon />
            </a>
          )}
          <button
            type="button"
            className={buttonClass.quiet}
            onClick={() => onConfigure(model)}
            aria-label={t('models.configure_label', { model: model.name })}
          >
            <FadersIcon />
            <span className="hidden xl:inline">{t('models.configure')}</span>
          </button>
          {onDuplicate && (
            <button
              type="button"
              className={buttonClass.quiet}
              onClick={() => onDuplicate(model)}
              aria-label={duplicateLabel}
              title={duplicateLabel}
            >
              <DuplicateIcon />
            </button>
          )}
          {canBenchmark && onBenchmark && (
            <button
              type="button"
              // While measuring it keeps the focus but starts nothing; the
              // other models wait their turn.
              className={`${buttonClass.quiet} aria-disabled:cursor-progress aria-disabled:opacity-70`}
              aria-disabled={measuring || undefined}
              disabled={benchmarking !== null && !measuring}
              onClick={measuring ? undefined : () => onBenchmark(model.name)}
              aria-label={benchmarkLabel}
              title={benchmarkLabel}
            >
              {measuring ? <SpinnerIcon /> : <GaugeIcon />}
            </button>
          )}
          <button
            type="button"
            className={`${buttonClass.quiet} hover:text-alarm`}
            onClick={() => onDelete(model)}
            aria-label={deleteLabel}
            title={deleteLabel}
          >
            <TrashIcon />
          </button>
        </div>
      </td>
    </tr>
  )
}

function supportsAnchors(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area: block-end')
}

/**
 * Load a model into memory: a button that opens a small list of how long it
 * stays there. The list is a popover anchored to the button (Esc or a click
 * outside close it); browsers without anchor positioning get it placed by
 * script under the button.
 */
function LoadMenu({
  model,
  loading,
  onLoad,
}: {
  model: string
  loading: boolean
  onLoad: (name: string, keepAlive: KeepAlive) => void
}) {
  const { t, format } = useI18n()
  const id = useId()
  const panelId = `${id}-keep-alive`
  const titleId = `${id}-title`
  const anchor = `--load${id.replace(/[^\w-]/g, '')}`
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  const place = () => {
    const button = trigger.current
    const element = panel.current
    if (!button || !element || supportsAnchors()) return
    const box = button.getBoundingClientRect()
    const below = window.innerHeight - box.bottom > 220
    element.style.top = below ? `${box.bottom + 4}px` : 'auto'
    element.style.bottom = below ? 'auto' : `${window.innerHeight - box.top + 4}px`
    element.style.right = `${Math.max(8, window.innerWidth - box.right)}px`
    element.style.left = 'auto'
  }

  const choose = (keepAlive: KeepAlive) => {
    const element = panel.current
    if (element && typeof element.hidePopover === 'function' && element.matches(':popover-open')) element.hidePopover()
    trigger.current?.focus()
    onLoad(model, keepAlive)
  }

  const label = (choice: (typeof KEEP_ALIVE_CHOICES)[number]) =>
    choice.minutes ? format.minutes(choice.minutes) : choice.hours ? format.hours(choice.hours) : t('load.forever')
  const name = loading ? t('load.busy_label', { model }) : t('load.label', { model })

  return (
    <>
      <button
        ref={trigger}
        type="button"
        // While loading it stays focusable (a disabled button would drop the
        // focus) but opens nothing.
        popoverTarget={loading ? undefined : panelId}
        aria-disabled={loading || undefined}
        className={`${buttonClass.quiet} aria-disabled:cursor-progress aria-disabled:opacity-70`}
        onClick={loading ? undefined : place}
        aria-label={name}
        title={name}
        style={{ anchorName: anchor } as CSSProperties}
      >
        {loading ? <SpinnerIcon /> : <LoadIcon />}
      </button>
      <div
        ref={panel}
        id={panelId}
        popover="auto"
        className="load-panel"
        style={{ positionAnchor: anchor } as CSSProperties}
      >
        <p id={titleId} className="px-2.5 pt-1.5 pb-1 text-xs text-hay">
          {t('load.menu_title')}
        </p>
        <ul aria-labelledby={titleId}>
          {KEEP_ALIVE_CHOICES.map((choice) => (
            <li key={String(choice.value)}>
              <button
                type="button"
                className="w-full rounded-md px-2.5 py-1.5 text-left text-sm text-ink hover:bg-stall-raised"
                onClick={() => choose(choice.value)}
              >
                {label(choice)}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
