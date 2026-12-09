import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n, detectLocale, I18nProvider, LOCALE_KEY, useI18n, type TextKey } from './i18n'
import { GB, MB, TB } from './memory'

/** The languages the browser asks for, most preferred first. */
function browserLanguages(languages: string[]) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(languages[0] ?? '')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the language at the start', () => {
  it('is the one chosen before', () => {
    browserLanguages(['en-US'])
    localStorage.setItem(LOCALE_KEY, 'es')
    expect(detectLocale()).toBe('es')
  })

  it('ignores a saved choice there is no translation for', () => {
    browserLanguages(['es-ES'])
    localStorage.setItem(LOCALE_KEY, 'xx')
    expect(detectLocale()).toBe('es')
  })

  it.each([
    [['es-MX', 'en-US'], 'es'],
    [['es'], 'es'],
    [['es-419'], 'es'],
    [['fr-FR', 'es-AR'], 'es'],
    [['en-GB', 'es-ES'], 'en'],
    [['fr-FR', 'de-DE'], 'en'],
    [[], 'en'],
  ])('with the browser asking for %j, is %s', (languages, expected) => {
    browserLanguages(languages)
    expect(detectLocale()).toBe(expected)
  })
})

function LanguageProbe() {
  const { t, locale, setLocale } = useI18n()
  return (
    <div>
      <p>{t('common.cancel')}</p>
      <button type="button" onClick={() => setLocale(locale === 'en' ? 'es' : 'en')}>
        switch
      </button>
      <button type="button" onClick={() => setLocale('xx')}>
        unknown
      </button>
    </div>
  )
}

describe('I18nProvider', () => {
  it('starts in the detected language and marks the page with it', () => {
    browserLanguages(['es-ES'])
    render(
      <I18nProvider>
        <LanguageProbe />
      </I18nProvider>,
    )
    expect(screen.getByText('Cancelar')).toBeInTheDocument()
    expect(document.documentElement).toHaveAttribute('lang', 'es')
    expect(localStorage.getItem(LOCALE_KEY)).toBeNull()
  })

  it('switches language, remembers the choice and updates the page’s language', async () => {
    browserLanguages(['en-US'])
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <LanguageProbe />
      </I18nProvider>,
    )
    expect(document.documentElement).toHaveAttribute('lang', 'en')
    await user.click(screen.getByRole('button', { name: 'switch' }))
    expect(screen.getByText('Cancelar')).toBeInTheDocument()
    expect(document.documentElement).toHaveAttribute('lang', 'es')
    expect(localStorage.getItem(LOCALE_KEY)).toBe('es')
  })

  it('ignores a language there is no translation for', async () => {
    const user = userEvent.setup()
    render(
      <I18nProvider locale="es">
        <LanguageProbe />
      </I18nProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'unknown' }))
    expect(screen.getByText('Cancelar')).toBeInTheDocument()
    expect(localStorage.getItem(LOCALE_KEY)).toBeNull()
  })

  it('is English without a provider', () => {
    render(<LanguageProbe />)
    expect(screen.getByText('Cancel')).toBeInTheDocument()
  })
})

describe('messages', () => {
  const en = createI18n('en')
  const es = createI18n('es')

  it('fill in their values', () => {
    expect(en.t('toast.added', { server: 'GPU Server' })).toBe('Added GPU Server')
    expect(es.t('toast.added', { server: 'GPU Server' })).toBe('GPU Server añadido')
  })

  it('write numbers the language’s way, without grouping', () => {
    expect(es.t('unit.hours', { value: 1.5 })).toBe('1,5 h')
    expect(en.t('unit.hours', { value: 1.5 })).toBe('1.5 h')
    expect(es.t('failure_hint.refused_port', { port: 11434 })).toBe('El puerto por defecto de Ollama es el 11434.')
  })

  it('leave a value they are not given as it is', () => {
    expect(en.t('toast.added')).toBe('Added {server}')
  })

  it('pick the plural form for the count', () => {
    expect(en.t('import.imported', { count: 1 })).toBe('Imported 1 server.')
    expect(en.t('import.imported', { count: 3 })).toBe('Imported 3 servers.')
    expect(en.t('import.imported', { count: 0 })).toBe('Imported 0 servers.')
    expect(es.t('import.imported', { count: 1 })).toBe('Se ha importado 1 servidor.')
    expect(es.t('import.imported', { count: 3 })).toBe('Se han importado 3 servidores.')
    expect(es.t('import.imported', { count: 0 })).toBe('Se han importado 0 servidores.')
  })

  it('fall back to English, and to the key itself', () => {
    expect(createI18n('xx').t('common.cancel')).toBe('Cancel')
    expect(en.t('no.such.key' as TextKey)).toBe('no.such.key')
  })

  it('take React elements as values', () => {
    render(<p>{en.rich('toast.added', { server: <strong>GPU Server</strong> })}</p>)
    expect(screen.getByText('GPU Server').tagName).toBe('STRONG')
    expect(screen.getByText('GPU Server').parentElement).toHaveTextContent('Added GPU Server')
  })
})

describe('formats', () => {
  const now = Date.parse('2026-12-08T12:00:00Z')
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
  const en = createI18n('en').format
  const es = createI18n('es').format

  it('sizes, in binary units, like the memory of a machine', () => {
    expect(en.bytes(5 * GB)).toBe('5.0 GB')
    // What the Ollama CLI and Hugging Face call 5.2 GB, counting 10⁹ bytes to the GB.
    expect(en.bytes(5_200_000_000)).toBe('4.8 GB')
    expect(es.bytes(5_200_000_000)).toBe('4,8 GB')
    expect(en.bytes(120 * GB)).toBe('120 GB')
    expect(en.bytes(1.5 * TB)).toBe('1.50 TB')
    expect(en.bytes(274_000_000)).toBe('261 MB')
    expect(en.bytes(1024)).toBe('1 KB')
    expect(en.bytes(1023)).toBe('1,023 B')
    expect(es.rate(12.5 * MB)).toBe('12,5 MB/s')
    expect(en.rate(150 * MB)).toBe('150 MB/s')
  })

  it('memory in use against a server’s, in the same GB', () => {
    // A 24 GB GPU 95 % full: 22.8 of its 24 GB, where decimal GB would make it 24.5.
    expect(en.usage(0.95 * 24 * GB, 24)).toBe('22.8 / 24 GB')
    expect(es.usage(0.95 * 24 * GB, 24)).toBe('22,8 / 24 GB')
    expect(en.usage(24 * GB, 24)).toBe('24.0 / 24 GB')
    expect(es.gigabytes(7.5)).toBe('7,5 GB')
  })

  it('how long ago', () => {
    expect(en.age(ago(20), now)).toBe('just now')
    expect(es.age(ago(20), now)).toBe('ahora mismo')
    expect(en.age(ago(3 * 3600), now)).toBe('3 hours ago')
    expect(es.age(ago(3 * 3600), now)).toBe('hace 3 horas')
    expect(en.age(ago(24 * 3600), now)).toBe('yesterday')
    expect(es.age(ago(24 * 3600), now)).toBe('ayer')
    expect(es.age(null, now)).toBe('—')
  })

  it('durations', () => {
    expect(en.duration(45)).toBe('45 s')
    expect(es.duration(90)).toBe('2 min')
    expect(es.duration(5400)).toBe('1,5 h')
  })

  it('percentages', () => {
    expect(en.percent(0.45)).toBe('45%')
    expect(es.percent(0.45)).toBe('45 %')
  })

  it('lists', () => {
    expect(en.list(['mirostat', 'stop', 'seed'])).toBe('mirostat, stop, and seed')
    expect(es.list(['mirostat', 'stop', 'seed'])).toBe('mirostat, stop y seed')
  })

  it('context lengths and dates', () => {
    expect(es.context(32768)).toBe('32K')
    expect(es.context(1_048_576)).toBe('1M')
    expect(es.date('2026-12-01T10:00:00Z')).toMatch(/2026/)
    expect(es.date(null)).toBe('')
  })
})
