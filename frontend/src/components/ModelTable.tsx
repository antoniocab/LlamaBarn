import { useId, useMemo, useState } from 'react'
import type { LocalModel } from '../lib/api'
import { chatLink } from '../lib/connections'
import { formatAge, formatBytes, formatDate, sameModel } from '../lib/format'
import { ArrowDownIcon, DownloadIcon, ExternalIcon, FadersIcon, SearchIcon, TrashIcon } from './icons'
import { buttonClass, inputClass } from './ui'

type SortKey = 'name' | 'params' | 'size' | 'modified'
type Direction = 'ascending' | 'descending'
interface Sort {
  key: SortKey
  direction: Direction
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/** "8.2B" → 8.2e9, "137M" → 1.37e8 */
function parameterCount(value: string | null): number {
  const match = value?.match(/^([\d.]+)\s*([KMBT])?/i)
  if (!match) return -1
  const scale: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }
  return Number(match[1]) * (scale[(match[2] ?? '').toUpperCase()] ?? 1)
}

const compare: Record<SortKey, (a: LocalModel, b: LocalModel) => number> = {
  name: (a, b) => collator.compare(a.name, b.name),
  params: (a, b) => parameterCount(a.parameter_size) - parameterCount(b.parameter_size),
  size: (a, b) => a.size - b.size,
  modified: (a, b) => (Date.parse(a.modified_at ?? '') || 0) - (Date.parse(b.modified_at ?? '') || 0),
}

const LABELS: Record<SortKey, string> = { name: 'Name', params: 'Parameters', size: 'Size', modified: 'Modified' }

interface ModelTableProps {
  models: LocalModel[] | null
  totalSize: number
  error: string | null
  /** Names of the models loaded in memory. */
  loaded: ReadonlySet<string>
  /** A model to draw attention to, such as one just saved or pulled. */
  highlight: string | null
  /** The server's chat app, with {model} where the model name goes. */
  chatUrl: string | null
  /** False until the server answers: nothing can be pulled to it before. */
  canPull: boolean
  onConfigure: (model: LocalModel) => void
  onDelete: (model: LocalModel) => void
  onPull: () => void
  onRetry: () => void
}

export function ModelTable({
  models,
  totalSize,
  error,
  loaded,
  highlight,
  chatUrl,
  canPull,
  onConfigure,
  onDelete,
  onPull,
  onRetry,
}: ModelTableProps) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<Sort>({ key: 'modified', direction: 'descending' })
  const [announcement, setAnnouncement] = useState('')
  const captionId = useId()

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matching = (models ?? []).filter(
      (model) => !needle || model.name.toLowerCase().includes(needle) || model.family?.toLowerCase().includes(needle),
    )
    const factor = sort.direction === 'ascending' ? 1 : -1
    return matching.sort((a, b) => factor * compare[sort.key](a, b))
  }, [models, query, sort])

  const sortBy = (key: SortKey) => {
    // A new column starts ascending; the same column toggles.
    const direction: Direction = sort.key === key && sort.direction === 'ascending' ? 'descending' : 'ascending'
    setSort({ key, direction })
    setAnnouncement(`Sorted by ${LABELS[key]}, ${direction}`)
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
          {LABELS[key]}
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
            Models
          </h2>
          {models && models.length > 0 && (
            <p className="text-sm text-hay">
              <span className="font-mono text-ink">{models.length}</span> installed,{' '}
              <span className="font-mono text-ink">{formatBytes(totalSize)}</span> on disk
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
              placeholder="Search by name or family"
              aria-label="Search models"
              className={`${inputClass} w-full py-1.5 pl-9`}
            />
          </div>
          <button type="button" className={buttonClass.primary} onClick={onPull} disabled={!canPull}>
            <DownloadIcon />
            Pull model
          </button>
        </div>
      </div>

      {error && !models ? (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-rail-strong px-4 py-5 text-hay">
          <p className="min-w-0 flex-1">Couldn’t list the models: {error}</p>
          <button type="button" className={buttonClass.secondary} onClick={onRetry}>
            Try again
          </button>
        </div>
      ) : models && models.length === 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-rail-strong px-4 py-6 text-hay">
          <p className="min-w-0 flex-1">No models yet. Pull one from the Ollama library or Hugging Face to start.</p>
          <button type="button" className={buttonClass.primary} onClick={onPull}>
            <DownloadIcon />
            Pull model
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
              Installed models
            </caption>
            <thead className="text-xs text-hay">
              <tr className="border-b border-rail">
                {header('name')}
                <th scope="col" className="px-3 text-left font-medium">
                  Family
                </th>
                {header('params')}
                <th scope="col" className="px-3 text-left font-medium">
                  Quantization
                </th>
                {header('size', 'right')}
                {header('modified')}
                <th scope="col" className="px-3 text-right font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!models ? (
                <tr>
                  <td colSpan={7} className="px-3 py-1">
                    <span className="sr-only">Loading the models…</span>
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
                      inMemory={loaded.has(model.name)}
                      highlighted={highlight !== null && sameModel(model.name, highlight)}
                      chat={chatLink(chatUrl, model.name)}
                      onConfigure={onConfigure}
                      onDelete={onDelete}
                    />
                  ))
              )}
              {models && models.length > 0 && rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-hay">
                    No model matches “{query.trim()}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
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
  highlighted: boolean
  /** Link to chat with this model, when the server has a chat app. */
  chat: string | null
  onConfigure: (model: LocalModel) => void
  onDelete: (model: LocalModel) => void
}

function ModelRow({ model, inMemory, highlighted, chat, onConfigure, onDelete }: ModelRowProps) {
  return (
    <tr className={`border-t border-rail align-middle first:border-t-0 hover:bg-stall-raised/60 ${highlighted ? 'row-new' : ''}`}>
      <th scope="row" className="px-3 py-2.5 text-left font-normal">
        <span className="font-mono text-[0.8125rem] text-ink [overflow-wrap:anywhere]">{model.name}</span>
        {inMemory && (
          <span className="ml-2 inline-flex items-center gap-1 rounded-md bg-ember/12 px-1.5 py-0.5 align-[1px] text-[0.6875rem] font-medium text-ember">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-ember" />
            In memory
          </span>
        )}
        {model.remote_host && (
          <span className="ml-2 rounded-md bg-steel/25 px-1.5 py-0.5 align-[1px] text-[0.6875rem] font-medium text-hay">
            Cloud
          </span>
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
        {formatBytes(model.size)}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-hay">
        <time dateTime={model.modified_at ?? undefined} title={formatDate(model.modified_at)}>
          {formatAge(model.modified_at)}
        </time>
      </td>
      <td className="px-2 py-1.5">
        <div className="flex justify-end gap-0.5">
          {chat && (
            <a
              href={chat}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClass.quiet}
              aria-label={`Open in Chat: ${model.name} (new tab)`}
            >
              <ExternalIcon />
              <span className="hidden xl:inline">Open in Chat</span>
            </a>
          )}
          <button
            type="button"
            className={buttonClass.quiet}
            onClick={() => onConfigure(model)}
            aria-label={`Configure ${model.name}`}
          >
            <FadersIcon />
            <span className="hidden xl:inline">Configure</span>
          </button>
          <button
            type="button"
            className={`${buttonClass.quiet} hover:text-alarm`}
            onClick={() => onDelete(model)}
            aria-label={`Delete ${model.name}`}
          >
            <TrashIcon />
            <span className="hidden xl:inline">Delete</span>
          </button>
        </div>
      </td>
    </tr>
  )
}
