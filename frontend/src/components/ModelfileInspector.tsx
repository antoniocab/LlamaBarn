import { useEffect, useId, useRef, useState } from 'react'
import type { ModelDetails } from '../lib/api'
import { copyText } from '../lib/clipboard'
import { useExpertMode } from '../lib/expertMode'
import { useI18n } from '../lib/i18n'
import { CheckIcon, ChevronIcon, CopyIcon } from './icons'
import { buttonClass } from './ui'

/** How long "Copied" stays; a failure stays longer, to read what to do. */
const COPIED_MS = 2000
const FAILED_MS = 8000

// Screen readers skip a message repeated in the same live region: a no-break
// space, which isn't read, makes the next one differ.
let lastMessage = ''
function announceable(message: string): string {
  const next = message === lastMessage ? `${message} ` : message
  lastMessage = next
  return next
}

/** The model's Modelfile and template as Ollama keeps them, read-only, to read or copy. */
export function ModelfileInspector({ details }: { details: ModelDetails }) {
  const { t } = useI18n()
  const { expert } = useExpertMode()
  const [open, setOpen] = useState(false)
  const panelId = useId()
  return (
    <section>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((shown) => !shown)}
          className="flex items-center gap-2 font-medium text-ink"
        >
          <ChevronIcon size={14} className={`text-hay transition-transform ${open ? 'rotate-90' : ''}`} />
          {t('tuner.inspect')}
        </button>
      </h2>
      {/* Only drawn when open: a Modelfile can be long, with the whole license in it. */}
      <div id={panelId} hidden={!open} className="mt-3 space-y-4">
        {open && (
          <>
            {!expert && <p className="text-xs text-hay">{t('tuner.inspect_help')}</p>}
            <CodeBlock
              title={t('tuner.modelfile')}
              text={details.modelfile ?? null}
              copyLabel={t('tuner.copy_modelfile')}
              empty={t('tuner.no_modelfile')}
            />
            <CodeBlock
              title={t('tuner.template')}
              text={details.template ?? null}
              copyLabel={t('tuner.copy_template')}
              empty={t('tuner.no_template')}
            />
          </>
        )}
      </div>
    </section>
  )
}

interface CodeBlockProps {
  title: string
  text: string | null
  /** Names what the button copies: several bare "Copy" buttons sound alike. */
  copyLabel: string
  empty: string
}

function CodeBlock({ title, text, copyLabel, empty }: CodeBlockProps) {
  const { t } = useI18n()
  const titleId = useId()
  const code = useRef<HTMLPreElement>(null)
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [message, setMessage] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    if (text === null) return
    const copied = await copyText(text)
    window.clearTimeout(timer.current)
    setState(copied ? 'copied' : 'failed')
    setMessage(announceable(t(copied ? 'tuner.copied' : 'tuner.copy_failed')))
    // Ready to copy by hand: the whole text is selected.
    if (!copied && code.current) window.getSelection()?.selectAllChildren(code.current)
    timer.current = window.setTimeout(
      () => {
        setState('idle')
        setMessage('')
      },
      copied ? COPIED_MS : FAILED_MS,
    )
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id={titleId} className="mr-auto text-sm text-ink">
          {title}
        </h3>
        {text !== null && (
          <>
            {/* The message is the live region: outside the button, which only takes its name. */}
            <span
              role="status"
              className={`text-xs ${state === 'failed' ? 'text-[#ffb07a]' : 'text-sprout'} empty:hidden`}
            >
              {message}
            </span>
            <button
              type="button"
              className={buttonClass.compact}
              onClick={() => void copy()}
              aria-label={copyLabel}
            >
              {state === 'copied' ? <CheckIcon size={13} className="text-sprout" /> : <CopyIcon size={13} />}
              {t('tuner.copy')}
            </button>
          </>
        )}
      </div>
      {text === null ? (
        <p className="mt-1.5 text-xs text-hay">{empty}</p>
      ) : (
        // Scrolls by itself, so it takes focus to scroll with the keyboard.
        <div
          role="region"
          aria-labelledby={titleId}
          tabIndex={0}
          className="mt-1.5 max-h-72 overflow-auto rounded-lg border border-rail bg-night focus-visible:outline-2 focus-visible:outline-ember"
        >
          <pre ref={code} className="w-max min-w-full p-3 font-mono text-xs leading-relaxed whitespace-pre text-ink">
            {text}
          </pre>
        </div>
      )}
    </div>
  )
}
