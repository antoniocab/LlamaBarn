import { useEffect, useId, useRef, type RefObject } from 'react'
import type { HuggingFaceFiles, HuggingFaceModel } from '../lib/api'
import { errorText } from '../lib/errors'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import type { HuggingFaceSearch, RepoState, SearchState } from '../lib/useHuggingFace'
import { AlertIcon, ChevronIcon, DownloadIcon, ExternalIcon, HeartIcon, SearchIcon, SpinnerIcon } from './icons'
import { buttonClass, inputClass } from './ui'

/** The quantization that usually balances quality and memory best. */
const BALANCED = 'Q4_K_M'

interface HuggingFaceSectionProps {
  hf: HuggingFaceSearch
  /** Pull this model name (hf.co/owner/name:quantization). */
  onPull: (model: string) => void
}

/**
 * Search Hugging Face for GGUF repositories, then pull one of a repository's
 * quantizations in a click. Closed at first: typing a name stays the quick way.
 */
export function HuggingFaceSection({ hf, onPull }: HuggingFaceSectionProps) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  const headingId = useId()
  const panelId = useId()
  const inputId = useId()
  const hintId = useId()
  const input = useRef<HTMLInputElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  // Opening or leaving a repository replaces the focused button: say where focus goes next.
  const focusNext = useRef<'input' | 'back' | 'repo' | null>(null)
  const cameFrom = useRef<string | null>(null)

  useEffect(() => {
    const target = focusNext.current
    if (!target) return
    focusNext.current = null
    if (target === 'input') input.current?.focus()
    else if (target === 'back') back.current?.focus()
    else {
      const buttons = list.current ? [...list.current.querySelectorAll<HTMLElement>('[data-repo]')] : []
      ;(buttons.find((button) => button.dataset.repo === cameFrom.current) ?? input.current)?.focus()
    }
  })

  const toggle = () => {
    if (!hf.expanded) focusNext.current = 'input'
    hf.setExpanded(!hf.expanded)
  }
  const open = (repo: string) => {
    cameFrom.current = repo
    focusNext.current = 'back'
    hf.openRepo(repo)
  }
  const leave = () => {
    focusNext.current = 'repo'
    hf.closeRepo()
  }

  return (
    <section aria-labelledby={headingId} className="mt-5 border-t border-rail pt-4">
      <h2 id={headingId}>
        <button
          type="button"
          aria-expanded={hf.expanded}
          aria-controls={panelId}
          onClick={toggle}
          className="inline-flex items-center gap-2 rounded font-medium text-ink hover:text-[#ffb07a]"
        >
          <ChevronIcon size={14} className={`text-hay transition-transform ${hf.expanded ? 'rotate-90' : ''}`} />
          {t('hf.toggle')}
        </button>
      </h2>
      <div id={panelId} hidden={!hf.expanded} className="mt-3">
        <label htmlFor={inputId} className="sr-only">
          {t('hf.search_label')}
        </label>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-hay-dim" />
          <input
            ref={input}
            id={inputId}
            type="search"
            value={hf.query}
            onChange={(event) => {
              hf.setQuery(event.target.value)
              if (hf.repo) hf.closeRepo()
            }}
            placeholder={t('hf.placeholder')}
            spellCheck={false}
            autoComplete="off"
            aria-describedby={expert ? undefined : hintId}
            className={`${inputClass} w-full py-1.5 pl-9 text-sm`}
          />
        </div>
        {!expert && (
          <p id={hintId} className="mt-1.5 text-xs text-hay">
            {t('hf.hint')}
          </p>
        )}
        <p role="status" className="sr-only">
          {hf.expanded ? <Status hf={hf} /> : null}
        </p>
        {hf.repo ? (
          <Repository
            repo={hf.repo}
            backRef={back}
            onBack={leave}
            onRetry={() => hf.repo && hf.openRepo(hf.repo.repo)}
            onPull={onPull}
          />
        ) : (
          <Results search={hf.search} query={hf.query.trim()} listRef={list} onOpen={open} onRetry={hf.retrySearch} />
        )}
      </div>
    </section>
  )
}

/** What changed, for screen readers. */
function Status({ hf }: { hf: HuggingFaceSearch }) {
  const { t } = useI18n()
  const { repo, search } = hf
  if (repo) {
    if (repo.phase === 'loading') return t('hf.loading_files', { repo: repo.repo })
    if (repo.phase === 'done') {
      return repo.files.files.length ? t('hf.files_found', { count: repo.files.files.length }) : t('hf.no_files')
    }
    return null
  }
  if (!search) return null
  if (search.phase === 'searching') return t('hf.searching')
  if (search.phase === 'done') {
    return search.models.length ? t('hf.found', { count: search.models.length }) : t('hf.none', { query: search.query })
  }
  return null
}

function Results({
  search,
  query,
  listRef,
  onOpen,
  onRetry,
}: {
  search: SearchState | null
  query: string
  listRef: RefObject<HTMLUListElement | null>
  onOpen: (repo: string) => void
  onRetry: () => void
}) {
  const { t } = useI18n()
  if (!search) return null
  if (search.phase === 'failed') return <Failure error={search.error} onRetry={onRetry} />
  const models = search.models
  // Results of an earlier query stay, dimmed, until the new ones arrive.
  const stale = search.phase === 'searching' || search.query !== query
  if (!models) {
    return (
      <p className="mt-3 flex items-center gap-2 text-sm text-hay">
        <SpinnerIcon size={14} />
        {t('hf.searching')}
      </p>
    )
  }
  if (models.length === 0) {
    return <p className="mt-3 text-sm text-hay">{t('hf.none', { query: search.query })}</p>
  }
  return (
    <div className="mt-3" aria-busy={stale || undefined}>
      <p className="flex items-center gap-2 text-xs text-hay">
        {stale && <SpinnerIcon size={12} />}
        {t('hf.found', { count: models.length })}
      </p>
      <ul
        ref={listRef}
        aria-label={t('hf.results')}
        className={`mt-1.5 max-h-64 space-y-0.5 overflow-y-auto transition-opacity ${stale ? 'opacity-60' : ''}`}
      >
        {models.map((model) => (
          <li key={model.repo_id}>
            <RepositoryButton model={model} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function RepositoryButton({ model, onOpen }: { model: HuggingFaceModel; onOpen: (repo: string) => void }) {
  const { t, format } = useI18n()
  return (
    <button
      type="button"
      data-repo={model.repo_id}
      onClick={() => onOpen(model.repo_id)}
      className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-stall-raised"
    >
      <span className="min-w-0 flex-1">
        <span className="block font-mono text-[0.8125rem] text-ink [overflow-wrap:anywhere]">{model.repo_id}</span>
        {model.last_modified && (
          <span className="mt-0.5 block text-[0.6875rem] text-hay-dim">
            {t('hf.updated', { age: format.age(model.last_modified) })}
          </span>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-3 font-mono text-xs text-hay">
        <span className="inline-flex items-center gap-1">
          <DownloadIcon size={12} />
          {format.compact(model.downloads)}
          <span className="sr-only"> {t('hf.downloads', { count: model.downloads })}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <HeartIcon size={12} />
          {format.compact(model.likes)}
          <span className="sr-only"> {t('hf.likes', { count: model.likes })}</span>
        </span>
      </span>
      <ChevronIcon size={13} className="shrink-0 text-hay-dim" />
    </button>
  )
}

function Repository({
  repo,
  backRef,
  onBack,
  onRetry,
  onPull,
}: {
  repo: RepoState
  backRef: RefObject<HTMLButtonElement | null>
  onBack: () => void
  onRetry: () => void
  onPull: (model: string) => void
}) {
  const { t } = useI18n()
  return (
    <div className="mt-3">
      <div className="flex items-center gap-2">
        <button ref={backRef} type="button" className={`${buttonClass.quiet} -ml-2.5`} onClick={onBack}>
          <ChevronIcon size={14} className="rotate-180" />
          {t('hf.back')}
        </button>
        <a
          href={`https://huggingface.co/${repo.repo}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t('hf.open_page', { repo: repo.repo })}
          className="ml-auto inline-flex min-w-0 items-center gap-1.5 rounded font-mono text-xs text-hay hover:text-ink"
        >
          <span className="truncate">{repo.repo}</span>
          <ExternalIcon size={12} className="shrink-0" />
        </a>
      </div>
      {repo.phase === 'loading' ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-hay">
          <SpinnerIcon size={14} />
          {t('hf.loading_files', { repo: repo.repo })}
        </p>
      ) : repo.phase === 'failed' ? (
        <Failure error={repo.error} onRetry={onRetry} />
      ) : (
        <Files files={repo.files} onPull={onPull} />
      )}
    </div>
  )
}

function Files({ files, onPull }: { files: HuggingFaceFiles; onPull: (model: string) => void }) {
  const { t, format } = useI18n()
  const { expert } = useExpertMode()
  return (
    <>
      {files.gated && (
        <p className="mt-3 flex gap-1.5 text-xs text-[#ffb07a]">
          <AlertIcon size={13} className="mt-px shrink-0" />
          <span>{t('hf.gated')}</span>
        </p>
      )}
      {files.files.length === 0 ? (
        <p className="mt-3 text-sm text-hay">{t('hf.no_files')}</p>
      ) : (
        <>
          {!expert && <p className="mt-3 text-xs text-hay">{t('hf.q4_note')}</p>}
          <ul
            aria-label={t('hf.quantizations', { repo: files.repo_id })}
            className="mt-2 max-h-72 divide-y divide-rail overflow-y-auto rounded-lg border border-rail"
          >
            {files.files.map((file) => (
              <li key={file.filename} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-[0.8125rem] text-ink [overflow-wrap:anywhere]">
                      {file.quant ?? file.filename}
                    </span>
                    {!expert && file.quant === BALANCED && (
                      <span className="rounded-md bg-ember/12 px-1.5 py-0.5 text-[0.6875rem] font-medium text-ember">
                        {t('hf.recommended')}
                      </span>
                    )}
                    {file.parts > 1 && (
                      <span className="rounded-md bg-stall-raised px-1.5 py-0.5 text-[0.6875rem] text-hay">
                        {t('hf.parts', { count: file.parts })}
                      </span>
                    )}
                  </p>
                  {file.quant && (
                    <p className="mt-0.5 truncate font-mono text-[0.6875rem] text-hay-dim" title={file.filename}>
                      {file.filename}
                    </p>
                  )}
                </div>
                <span className="shrink-0 font-mono text-xs text-ink">
                  {file.size === null ? '—' : format.bytes(file.size)}
                </span>
                <button
                  type="button"
                  className={buttonClass.compact}
                  onClick={() => onPull(file.ollama_name)}
                  aria-label={t('hf.pull_label', { model: file.ollama_name })}
                >
                  <DownloadIcon size={13} />
                  {t('pull.submit')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function Failure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n()
  return (
    <div
      role="alert"
      className="mt-3 flex flex-wrap items-start gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-sm text-[#ffc2c8]"
    >
      <AlertIcon className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{errorText(error, t)}</p>
      <button type="button" className={buttonClass.compact} onClick={onRetry}>
        {t('common.try_again')}
      </button>
    </div>
  )
}
