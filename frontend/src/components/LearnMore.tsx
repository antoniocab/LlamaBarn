import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { ChevronIcon } from './icons'

interface LearnMoreProps {
  /** Paragraphs, separated by blank lines. */
  text: string
  /** The visible label; "Learn more" by default. */
  summary?: string
  /** What it is about, for screen readers when the label alone doesn't say. */
  topic?: string
  className?: string
}

/** A longer explanation, closed until asked for. Expert mode leaves it out. */
export function LearnMore({ text, summary, topic, className = '' }: LearnMoreProps) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  if (expert) return null
  return (
    <details className={`group/learn ${className}`}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs font-medium text-hay hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronIcon size={12} className="transition-transform group-open/learn:rotate-90" />
        {summary ?? t('common.learn_more')}
        {topic && <span className="sr-only">: {topic}</span>}
      </summary>
      <div className="mt-2 max-w-prose space-y-2 border-l-2 border-rail-strong pl-3 text-xs leading-relaxed text-hay">
        {text.split('\n\n').map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
    </details>
  )
}
