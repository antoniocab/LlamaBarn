import { useCallback, useEffect, useRef, useState } from 'react'
import { api, isAbort, type HuggingFaceFiles, type HuggingFaceModel } from './api'

/** Search once typing pauses for this long. */
export const SEARCH_DEBOUNCE_MS = 350
/** Shorter queries match too much to help. */
export const MIN_QUERY_LENGTH = 2

export type SearchState =
  /** `models`: the previous results, shown until the new ones arrive. */
  | { phase: 'searching'; query: string; models: HuggingFaceModel[] | null }
  | { phase: 'done'; query: string; models: HuggingFaceModel[] }
  | { phase: 'failed'; query: string; error: unknown }

export type RepoState =
  | { phase: 'loading'; repo: string }
  | { phase: 'done'; repo: string; files: HuggingFaceFiles }
  | { phase: 'failed'; repo: string; error: unknown }

export interface HuggingFaceSearch {
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  query: string
  setQuery: (query: string) => void
  /** null until the query is long enough. */
  search: SearchState | null
  retrySearch: () => void
  /** The repository whose files are shown, if one is. */
  repo: RepoState | null
  openRepo: (repo: string) => void
  closeRepo: () => void
}

/**
 * Searching Hugging Face from the Pull dialog. It lives as long as the dialog
 * does, so a search survives a download: after one, the next quantization is a
 * click away. Each new search or repository cancels the request before it.
 */
export function useHuggingFaceSearch(): HuggingFaceSearch {
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<SearchState | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [repo, setRepo] = useState<RepoState | null>(null)
  const filesRequest = useRef<AbortController | null>(null)
  const words = query.trim()

  useEffect(() => {
    if (words.length < MIN_QUERY_LENGTH) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setSearch((previous) => ({
        phase: 'searching',
        query: words,
        models: previous && previous.phase !== 'failed' ? previous.models : null,
      }))
      api.searchHuggingFace(words, controller.signal).then(
        (data) => setSearch({ phase: 'done', query: words, models: data.models }),
        (error: unknown) => {
          if (!isAbort(error)) setSearch({ phase: 'failed', query: words, error })
        },
      )
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [words, attempt])

  useEffect(() => () => filesRequest.current?.abort(), [])

  const openRepo = useCallback((id: string) => {
    filesRequest.current?.abort()
    const controller = new AbortController()
    filesRequest.current = controller
    setRepo({ phase: 'loading', repo: id })
    api.huggingFaceFiles(id, controller.signal).then(
      (files) => {
        if (filesRequest.current === controller) setRepo({ phase: 'done', repo: id, files })
      },
      (error: unknown) => {
        if (!isAbort(error) && filesRequest.current === controller) setRepo({ phase: 'failed', repo: id, error })
      },
    )
  }, [])

  const closeRepo = useCallback(() => {
    filesRequest.current?.abort()
    filesRequest.current = null
    setRepo(null)
  }, [])

  const retrySearch = useCallback(() => setAttempt((count) => count + 1), [])

  return {
    expanded,
    setExpanded,
    query,
    setQuery,
    search: words.length < MIN_QUERY_LENGTH ? null : search,
    retrySearch,
    repo,
    openRepo,
    closeRepo,
  }
}
