import { useEffect, useRef } from 'react'
import { api, type Connection, type Health } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { ConnectionForm } from './ConnectionForm'
import { ConnectionImport, type ConnectionImportHandle } from './ConnectionImport'
import { Logo } from './Logo'
import { LanguageSelect } from './Preferences'

interface OnboardingProps {
  health: Health
  /** Move focus to the heading: the page changed because of something the person did. */
  focusOnStart?: boolean
  onCreated: (connection: Connection) => void
  /** Servers came from an export file: every saved server now. */
  onImported: (connections: Connection[]) => void
}

/** The whole page while no server is saved: nothing else works without one. */
export function Onboarding({ health, focusOnStart = false, onCreated, onImported }: OnboardingProps) {
  const { t } = useI18n()
  const heading = useRef<HTMLHeadingElement>(null)
  const importer = useRef<ConnectionImportHandle>(null)

  useEffect(() => {
    if (focusOnStart) heading.current?.focus()
  }, [focusOnStart])

  useEffect(() => {
    document.title = t('title.welcome')
    return () => {
      document.title = 'LlamaBarn'
    }
  }, [t])

  return (
    <main className="mx-auto w-full max-w-xl px-4 pt-10 pb-16 sm:pt-16">
      <div className="flex items-center gap-3">
        <Logo size={44} />
        <p className="text-[1.625rem] leading-none font-semibold tracking-[-0.01em]">
          <span className="text-ink">Llama</span>
          <span className="text-ember">Barn</span>
        </p>
        <LanguageSelect className="ml-auto" />
      </div>

      <h1
        ref={heading}
        tabIndex={-1}
        className="mt-10 text-[1.75rem] leading-tight font-semibold text-ink focus:outline-none"
      >
        {t('onboarding.title')}
      </h1>
      <p className="mt-2 text-hay">{t('onboarding.intro')}</p>

      <div className="mt-8 rounded-2xl border border-rail bg-stall p-5 sm:p-7">
        <ConnectionForm
          connections={[]}
          suggestedUrl={health.local_ollama_url}
          submitLabel={t('onboarding.submit')}
          busyLabel={t('common.saving')}
          save={api.createConnection}
          onSaved={onCreated}
        />
      </div>

      <p className="mt-5 text-sm text-hay">
        {t('onboarding.import_intro')}{' '}
        <button
          type="button"
          className="font-medium text-ember underline-offset-4 hover:underline"
          onClick={() => importer.current?.choose()}
        >
          {t('onboarding.import')}
        </button>
      </p>
      {/* The summary shows here first; the dashboard takes over once it is closed. */}
      <ConnectionImport
        ref={importer}
        onClosed={(result) => {
          if (result && result.imported.length > 0) onImported(result.connections)
        }}
      />

      <p className="mt-6 text-xs text-hay-dim">{t('footer.version', { version: health.app_version })}</p>
    </main>
  )
}
