import { useId } from 'react'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { GlobeIcon } from './icons'

/** The language of the interface: a native select, each language named in its own words. */
export function LanguageSelect({ className = '' }: { className?: string }) {
  const { locale, locales, setLocale, t } = useI18n()
  const id = useId()
  return (
    <div className={`relative flex items-center ${className}`}>
      <label htmlFor={id} className="sr-only">
        {t('language.label')}
      </label>
      <GlobeIcon size={15} className="pointer-events-none absolute left-2.5 text-hay" />
      <select
        id={id}
        value={locale}
        onChange={(event) => setLocale(event.target.value)}
        className="h-9 cursor-pointer appearance-none rounded-lg border border-transparent bg-transparent pr-3 pl-8 text-sm text-hay transition-colors hover:border-rail-strong hover:text-ink focus-visible:text-ink"
      >
        {locales.map((option) => (
          <option key={option.id} value={option.id} lang={option.id} className="bg-stall text-ink">
            {option.name}
          </option>
        ))}
      </select>
    </div>
  )
}

/** Expert mode: a switch, saved for next time. */
export function ExpertToggle() {
  const { expert, setExpert } = useExpertMode()
  const { t } = useI18n()
  const descriptionId = useId()
  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={expert}
        aria-describedby={descriptionId}
        onClick={() => setExpert(!expert)}
        className={`inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm transition-colors hover:text-ink ${
          expert ? 'text-ink' : 'text-hay'
        }`}
      >
        <span
          aria-hidden="true"
          className={`relative h-4 w-7 shrink-0 rounded-full transition-colors after:absolute after:top-0.5 after:left-0.5 after:size-3 after:rounded-full after:bg-ink after:transition-transform motion-reduce:after:transition-none ${
            expert ? 'bg-ember after:translate-x-3' : 'bg-rail-strong'
          }`}
        />
        {t('expert.label')}
      </button>
      <span id={descriptionId} className="sr-only">
        {t('expert.description')}
      </span>
    </>
  )
}
