import { useId, type ReactNode } from 'react'
import { useI18n } from '../lib/i18n'
import { AlertIcon } from './icons'
import { Modal } from './Modal'
import { buttonClass } from './ui'

interface ConfirmDialogProps {
  open: boolean
  title: ReactNode
  children: ReactNode
  confirmLabel: string
  busyLabel: string
  busy: boolean
  error: string | null
  onConfirm: () => void
  onClose: () => void
}

/** Confirmation for a destructive action. Focus starts on the safe choice. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busyLabel,
  busy,
  error,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const { t } = useI18n()
  const titleId = useId()
  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal">
      <div className="p-6">
        <h1 id={titleId} className="text-lg font-semibold text-ink">
          {title}
        </h1>
        <div className="mt-2 text-hay">{children}</div>
        {error && (
          <p role="alert" className="mt-4 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-[#ffc2c8]">
            <AlertIcon className="mt-0.5 shrink-0" />
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className={buttonClass.secondary} onClick={onClose} data-autofocus>
            {t('common.cancel')}
          </button>
          <button type="button" className={buttonClass.danger} onClick={onConfirm} disabled={busy}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  )
}
