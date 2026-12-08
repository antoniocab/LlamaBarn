// Translations without a library. Each language is one JSON file in
// src/locales, found at build time: adding a language takes only its file.
// en.json is the reference: its keys type `t`, and any key another language
// leaves out falls back to English.

import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import en from '../locales/en.json'
import { createFormat, type Format } from './format'

type Messages = typeof en
export type MessageKey = keyof Messages
/** Keys whose text depends on a count: `{ "one": "…", "other": "…" }`. */
export type PluralKey = { [K in MessageKey]: Messages[K] extends string ? never : K }[MessageKey]
export type TextKey = Exclude<MessageKey, PluralKey>

export type Params = Readonly<Record<string, string | number>>
export type RichParams = Readonly<Record<string, ReactNode>>

export interface Translate {
  (key: TextKey, params?: Params): string
  (key: PluralKey, params: Params & { count: number }): string
}

export interface TranslateRich {
  (key: TextKey, params: RichParams): ReactNode
  (key: PluralKey, params: RichParams & { count: number }): ReactNode
}

type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }
type Catalog = Readonly<Record<string, string | PluralForms>>

export const FALLBACK_LOCALE = 'en'
export const LOCALE_KEY = 'llamabarn:locale'

const files = import.meta.glob<Catalog>('../locales/*.json', { eager: true, import: 'default' })

/** Every language there is a file for, by code ("en", "es", …). */
export const CATALOGS: Readonly<Record<string, Catalog>> = Object.fromEntries(
  Object.entries(files).map(([path, catalog]) => [path.replace(/^.*\/([^/]+)\.json$/, '$1'), catalog]),
)

export interface LocaleOption {
  id: string
  /** The language's name in that language. */
  name: string
}

export const LOCALES: LocaleOption[] = Object.keys(CATALOGS)
  .sort()
  .map((id) => ({ id, name: String(CATALOGS[id]['language.name'] ?? id) }))

export function isLocale(value: unknown): value is string {
  return typeof value === 'string' && Object.hasOwn(CATALOGS, value)
}

/** Whether en.json has this key: for keys built from codes the API sends. */
export function isTextKey(key: string): key is TextKey {
  return Object.hasOwn(en, key) && typeof (en as Catalog)[key] === 'string'
}

function stored(): string | null {
  try {
    return localStorage.getItem(LOCALE_KEY)
  } catch {
    return null
  }
}

/** The saved choice, else the first of the browser's languages there is a file for, else English. */
export function detectLocale(): string {
  const saved = stored()
  if (isLocale(saved)) return saved
  const preferred = typeof navigator === 'undefined' ? [] : [...(navigator.languages ?? []), navigator.language]
  for (const tag of preferred) {
    if (!tag) continue
    const language = tag.toLowerCase().split('-')[0]
    if (isLocale(language)) return language
  }
  return FALLBACK_LOCALE
}

const pluralRules = new Map<string, Intl.PluralRules>()
function pluralRule(locale: string, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(locale)
  if (!rules) {
    rules = new Intl.PluralRules(locale)
    pluralRules.set(locale, rules)
  }
  return rules.select(count)
}

const PLACEHOLDER = /\{(\w+)\}/g

export interface I18n {
  locale: string
  setLocale: (locale: string) => void
  locales: LocaleOption[]
  t: Translate
  /** Like `t`, with React elements as values: a model name in monospace, a link… */
  rich: TranslateRich
  format: Format
}

export function createI18n(locale: string, setLocale: (locale: string) => void = () => {}): I18n {
  const catalog = CATALOGS[locale] ?? {}
  const fallback = CATALOGS[FALLBACK_LOCALE] ?? {}
  // Numbers in sentences: the locale's decimal sign, no grouping (ports, years and counts read better).
  const numbers = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 2 })

  const template = (key: string, params?: Readonly<Record<string, unknown>>): string => {
    const message = catalog[key] ?? fallback[key]
    if (message === undefined) return key
    if (typeof message === 'string') return message
    const count = Number(params?.count ?? 0)
    return message[pluralRule(locale, count)] ?? message.other
  }

  const value = (raw: unknown): string => (typeof raw === 'number' ? numbers.format(raw) : String(raw))

  const t = ((key: string, params?: Params) =>
    template(key, params).replace(PLACEHOLDER, (match, name: string) =>
      params && Object.hasOwn(params, name) ? value(params[name]) : match,
    )) as Translate

  const rich = ((key: string, params: RichParams) => {
    // Odd positions of the split are placeholder names.
    const parts = template(key, params).split(/\{(\w+)\}/)
    return (
      <>
        {parts.map((part, index) => {
          if (index % 2 === 0) return part
          if (!Object.hasOwn(params, part)) return `{${part}}`
          const item = params[part]
          return <Fragment key={index}>{typeof item === 'number' ? numbers.format(item) : item}</Fragment>
        })}
      </>
    )
  }) as TranslateRich

  return { locale, setLocale, locales: LOCALES, t, rich, format: createFormat(locale, t) }
}

// Without a provider (as in tests of a single component): English.
const I18nContext = createContext<I18n>(createI18n(FALLBACK_LOCALE))

export function useI18n(): I18n {
  return useContext(I18nContext)
}

interface I18nProviderProps {
  children: ReactNode
  /** For tests; otherwise the language is detected. */
  locale?: string
}

export function I18nProvider({ children, locale: initial }: I18nProviderProps) {
  const [locale, setCurrent] = useState(() => (isLocale(initial) ? initial : detectLocale()))

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const setLocale = useCallback((next: string) => {
    if (!isLocale(next)) return
    setCurrent(next)
    try {
      localStorage.setItem(LOCALE_KEY, next)
    } catch {
      // Private mode or storage turned off: the choice lasts until the page is reloaded.
    }
  }, [])

  const value = useMemo(() => createI18n(locale, setLocale), [locale, setLocale])
  return <I18nContext value={value}>{children}</I18nContext>
}
