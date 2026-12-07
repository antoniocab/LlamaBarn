import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertIcon, CheckIcon, CloseIcon } from './icons'

type Tone = 'success' | 'error'
type Notify = (tone: Tone, message: string) => void

interface Toast {
  id: number
  tone: Tone
  message: string
}

const ToastContext = createContext<Notify>(() => {})

export const useToast = () => useContext(ToastContext)

const AUTO_DISMISS_MS = 6000
let nextId = 0

/**
 * Notifications in one fixed place (a manual popover, so they sit above the
 * page and stay until closed or timed out). Confirmations leave on their own;
 * errors stay until dismissed. Screen readers hear each message once.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const region = useRef<HTMLElement>(null)
  const live = useRef<HTMLDivElement>(null)

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((toast) => toast.id !== id)), [])

  const notify = useCallback<Notify>((tone, message) => {
    setToasts((all) => [...all.slice(-3), { id: ++nextId, tone, message }])
    const doc = document as Document & { ariaNotify?: (message: string) => void }
    if (typeof doc.ariaNotify === 'function') doc.ariaNotify(message)
    else if (live.current) live.current.textContent = message
  }, [])

  useEffect(() => {
    const element = region.current
    if (!element || typeof element.showPopover !== 'function') return
    const shown = element.matches(':popover-open')
    if (toasts.length > 0 && !shown) element.showPopover()
    else if (toasts.length === 0 && shown) element.hidePopover()
  }, [toasts.length])

  return (
    <ToastContext value={notify}>
      {children}
      <div ref={live} className="sr-only" aria-live="polite" />
      <section ref={region} popover="manual" aria-label="Notifications" className="toasts">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </section>
    </ToastContext>
  )
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (toast.tone === 'error' || paused) return
    const timer = window.setTimeout(() => onDismiss(toast.id), AUTO_DISMISS_MS)
    return () => window.clearTimeout(timer)
  }, [toast, paused, onDismiss])

  const close = (button: HTMLButtonElement) => {
    // Keep keyboard users in the stack: move to the next notification, if any.
    const item = button.closest('[data-toast]')
    const next = item?.nextElementSibling ?? item?.previousElementSibling
    next?.querySelector<HTMLButtonElement>('button')?.focus()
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
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere] text-ink">{toast.message}</p>
      <button
        type="button"
        className="grid size-7 shrink-0 place-items-center rounded-md text-hay hover:bg-rail hover:text-ink"
        aria-label="Dismiss notification"
        onClick={(event) => close(event.currentTarget)}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
