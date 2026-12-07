import { useEffect, useRef, type ReactNode } from 'react'

interface ModalProps {
  open: boolean
  onClose: () => void
  /** id of the heading that names the dialog */
  labelledBy: string
  className?: string
  children: ReactNode
}

/**
 * A native modal <dialog>. The browser makes the page inert, keeps focus
 * inside, closes on Esc and gives focus back to the opener. `closedby="any"`
 * adds closing by clicking outside.
 */
export function Modal({ open, onClose, labelledBy, className = '', children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // React handles autoFocus itself, before showModal(); mark the control instead.
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  // Safari does not support closedby yet: close on a press and a release outside.
  useEffect(() => {
    const dialog = ref.current
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return
    const outside = (event: PointerEvent) => {
      const box = dialog.getBoundingClientRect()
      return (
        event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
      )
    }
    let pressedOutside = false
    const down = (event: PointerEvent) => {
      pressedOutside = outside(event)
    }
    const up = (event: PointerEvent) => {
      if (pressedOutside && outside(event)) dialog.close()
    }
    dialog.addEventListener('pointerdown', down)
    dialog.addEventListener('pointerup', up)
    return () => {
      dialog.removeEventListener('pointerdown', down)
      dialog.removeEventListener('pointerup', up)
    }
  }, [])

  return (
    <dialog ref={ref} closedby="any" aria-labelledby={labelledBy} onClose={onClose} className={className}>
      {children}
    </dialog>
  )
}
