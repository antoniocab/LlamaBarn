import { describe, expect, it } from 'vitest'
import { CATALOGS, FALLBACK_LOCALE, isTextKey, LOCALES } from '../lib/i18n'
import en from './en.json'

type Message = string | Readonly<Record<string, string>>

/** The {names} a message uses, in all its plural forms. */
function placeholders(message: Message | undefined): string[] {
  if (message === undefined) return []
  const texts = typeof message === 'string' ? [message] : Object.values(message)
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1])))].sort()
}

const translations = Object.keys(CATALOGS).filter((id) => id !== FALLBACK_LOCALE)

describe('the languages', () => {
  it('are English and Spanish, each named in its own words', () => {
    expect(LOCALES).toEqual([
      { id: 'en', name: 'English' },
      { id: 'es', name: 'Español' },
    ])
  })

  it.each(translations)('%s has every key English has, and no other', (id) => {
    expect(Object.keys(CATALOGS[id]).sort()).toEqual(Object.keys(en).sort())
  })

  it.each(translations)('%s uses the same placeholders as English in every message', (id) => {
    const differences = Object.entries(en)
      .filter(([key, message]) => placeholders(CATALOGS[id][key]).join() !== placeholders(message).join())
      .map(([key]) => key)
    expect(differences).toEqual([])
  })

  it.each(translations)('%s has the same plural messages as English', (id) => {
    const differences = Object.entries(en)
      .filter(([key, message]) => typeof CATALOGS[id][key] !== typeof message)
      .map(([key]) => key)
    expect(differences).toEqual([])
  })

  it.each(Object.keys(CATALOGS))('%s gives plural messages an "other" form and only forms the language has', (id) => {
    const forms = new Intl.PluralRules(id).resolvedOptions().pluralCategories
    for (const message of Object.values(CATALOGS[id])) {
      if (typeof message === 'string') continue
      expect(message).toHaveProperty('other')
      for (const form of Object.keys(message)) expect(forms).toContain(form)
    }
  })

  it.each(Object.keys(CATALOGS))('%s leaves no message empty', (id) => {
    const empty = Object.entries(CATALOGS[id])
      .filter(([, message]) => (typeof message === 'string' ? [message] : Object.values(message)).some((text) => !text.trim()))
      .map(([key]) => key)
    expect(empty).toEqual([])
  })
})

// The codes the API sends: backend/app/probe.py (why a server can't be
// reached), connections.py (a field's problem), main.py and ollama_client.py
// (errors); and the ones the API client adds in src/lib/api.ts.
const FAILURES = [
  'refused',
  'unknown_host',
  'tls_failed',
  'unreachable',
  'no_answer',
  'slow_answer',
  'connect_failed',
  'access_denied',
  'no_version_endpoint',
  'http_error',
  'not_ollama',
]
const PROBLEMS = [
  'invalid',
  'name_required',
  'name_too_long',
  'name_invisible',
  'name_duplicate',
  'url_required',
  'url_spaces',
  'url_too_long',
  'url_no_scheme',
  'url_bad_scheme',
  'url_no_host',
  'url_bad_port',
  'url_query',
  'url_invalid',
  'url_duplicate',
  'chat_url_no_scheme',
  'chat_url_no_host',
  'color_invalid',
  'mac_invalid',
  'broadcast_invalid',
  'vram_invalid',
  'ram_invalid',
  'preset_name_required',
  'preset_name_duplicate',
  'description_too_long',
  'description_invisible',
  'preset_empty',
]
const ERRORS = [
  'no_connections',
  'connection_required',
  'connection_not_found',
  'invalid_connection',
  'duplicate_connection',
  'store_failed',
  'wake_no_mac',
  'wake_failed',
  'unknown_endpoint',
  'ollama_unreachable',
  'ollama_timeout',
  'ollama_bad_response',
  'pull_connection_lost',
  'pull_incomplete',
  'llamabarn_unreachable',
  'http_status',
  'stream_unsupported',
  'benchmark_unsupported',
  'benchmark_no_tokens',
  'benchmark_busy',
  'huggingface_repo_invalid',
  'huggingface_unreachable',
  'huggingface_timeout',
  'huggingface_rate_limited',
  'huggingface_not_found',
  'huggingface_error',
  'huggingface_bad_response',
  'invalid_preset',
  'duplicate_preset',
  'preset_not_found',
  'copy_same_name',
]

describe('every code the API sends has a message', () => {
  it.each(FAILURES)('failure %s', (code) => {
    expect(isTextKey(`failure.${code}`)).toBe(true)
  })

  it.each(PROBLEMS)('field problem %s', (code) => {
    expect(isTextKey(`problem.${code}`)).toBe(true)
  })

  it.each(ERRORS)('error %s', (code) => {
    expect(isTextKey(`error.${code}`)).toBe(true)
  })
})
