import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../lib/i18n'
import { AlertIcon, CheckIcon, CloseIcon, ExternalIcon } from './icons'

type Tone = 'success' | 'error'
/** A link that goes with a notification, opened in a new tab. */
export interface ToastLink {
  label: string
  href: string
  /** Its accessible name, when the label alone is not enough. */
  description?: string
}
type Notify = (tone: Tone, message: string, link?: ToastLink | null) => void

interface Toast {
  id: number
  tone: Tone
  message: string
  link: ToastLink | null
}

const ToastContext = createContext<Notify>(() => {})

export const useToast = () => useContext(ToastContext)

/**
 * Notifications never take focus. The popover polyfill (browsers from before
 * the Popover API) moves it into a popover as it opens, like an early draft of
 * the spec did: put it back.
 */
function keepFocus(previous: Element | null): void {
  const now = document.activeElement
  if (now === previous) return
  if (previous instanceof HTMLElement && previous !== document.body) previous.focus({ preventScroll: true })
  else if (now instanceof HTMLElement) now.blur()
}

const AUTO_DISMISS_MS = 6000
/** Leave time to reach the link. */
const AUTO_DISMISS_WITH_LINK_MS = 12_000
let nextId = 0

/**
 * Notifications in one fixed place (a manual popover, so they sit above the
 * page and stay until closed or timed out). Confirmations leave on their own;
 * errors stay until dismissed. Screen readers hear each message once.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const [toasts, setToasts] = useState<Toast[]>([])
  const region = useRef<HTMLElement>(null)
  const live = useRef<HTMLDivElement>(null)

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((toast) => toast.id !== id)), [])

  const notify = useCallback<Notify>((tone, message, link = null) => {
    setToasts((all) => [...all.slice(-3), { id: ++nextId, tone, message, link }])
    const doc = document as Document & { ariaNotify?: (message: string) => void }
    if (typeof doc.ariaNotify === 'function') doc.ariaNotify(message)
    else if (live.current) live.current.textContent = message
  }, [])

  useEffect(() => {
    const element = region.current
    if (!element || typeof element.showPopover !== 'function') return
    const shown = element.matches(':popover-open')
    if (toasts.length > 0 && !shown) {
      const focused = document.activeElement
      element.showPopover()
      keepFocus(focused)
    } else if (toasts.length === 0 && shown) {
      element.hidePopover()
    }
  }, [toasts.length])

  return (
    <ToastContext value={notify}>
      {children}
      <div ref={live} className="sr-only" aria-live="polite" />
      <section ref={region} popover="manual" aria-label={t('toast.region')} className="toasts">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </section>
    </ToastContext>
  )
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const { t } = useI18n()
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (toast.tone === 'error' || paused) return
    const timer = window.setTimeout(() => onDismiss(toast.id), toast.link ? AUTO_DISMISS_WITH_LINK_MS : AUTO_DISMISS_MS)
    return () => window.clearTimeout(timer)
  }, [toast, paused, onDismiss])

  const close = (button: HTMLButtonElement) => {
    // Keep keyboard users in the stack: move to the next notification, if any.
    const item = button.closest('[data-toast]')
    const next = item?.nextElementSibling ?? item?.previousElementSibling
    next?.querySelector<HTMLButtonElement>('button[data-dismiss]')?.focus()
    onDismiss(toast.id)
  }

  const Icon = toast.tone === 'error' ? AlertIcon : CheckIcon
  return (
    <div
      data-toast
      className={`toast flex items-start gap-3 rounded-xl border bg-stall-raised p-3.5 pr-2 shadow-[0_12px_32px_-12px_rgb(0_0_0/0.8)] ${
        toast.tone === 'error' ? 'border-alarm/50' : 'border-rail-strong'
      }`}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false)
      }}
    >
      <Icon className={`mt-0.5 shrink-0 ${toast.tone === 'error' ? 'text-alarm' : 'text-sprout'}`} />
      <div className="min-w-0 flex-1">
        <p className="[overflow-wrap:anywhere] text-ink">{toast.message}</p>
        {toast.link && (
          <a
            href={toast.link.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={toast.link.description}
            className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-medium text-ember underline-offset-4 hover:underline"
          >
            {toast.link.label}
            <ExternalIcon size={14} />
          </a>
        )}
      </div>
      <button
        type="button"
        className="grid size-7 shrink-0 place-items-center rounded-md text-hay hover:bg-rail hover:text-ink"
        aria-label={t('toast.dismiss')}
        data-dismiss
        onClick={(event) => close(event.currentTarget)}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
