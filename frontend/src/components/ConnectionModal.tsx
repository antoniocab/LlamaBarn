import { useEffect, useId, useRef, useState } from 'react'
import { api, type Connection } from '../lib/api'
import { shortHost } from '../lib/connections'
import { errorText } from '../lib/errors'
import { useI18n } from '../lib/i18n'
import { ConnectionForm } from './ConnectionForm'
import { AlertIcon, CloseIcon, TrashIcon } from './icons'
import { Modal } from './Modal'
import { ColorDot } from './NodeIdentity'
import { buttonClass } from './ui'

interface ConnectionModalProps {
  open: boolean
  /** The server to edit, or null to add one. */
  editing: Connection | null
  /** Changes on every opening, so the form starts fresh. */
  session: number
  connections: Connection[]
  suggestedUrl?: string
  onClose: () => void
  onSaved: (connection: Connection, added: boolean) => void
  onRemoved: (connection: Connection) => void
}

export function ConnectionModal({ open, session, onClose, ...props }: ConnectionModalProps) {
  const titleId = useId()
  return (
    <Modal open={open} onClose={onClose} labelledBy={titleId} className="modal">
      <ConnectionEditor key={session} titleId={titleId} onClose={onClose} {...props} />
    </Modal>
  )
}

type EditorProps = Omit<ConnectionModalProps, 'open' | 'session'> & { titleId: string }

function ConnectionEditor({ titleId, editing, connections, suggestedUrl, onClose, onSaved, onRemoved }: EditorProps) {
  const { t, rich } = useI18n()
  const [confirming, setConfirming] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState<unknown>(null)
  const cancelRemove = useRef<HTMLButtonElement>(null)
  const askRemove = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)

  // Switching between the form and the confirmation moves focus with it.
  useEffect(() => {
    if (confirming) cancelRemove.current?.focus()
    else if (wasConfirming.current) askRemove.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])

  const remove = async () => {
    if (!editing || removing) return
    setRemoving(true)
    setRemoveError(null)
    try {
      await api.deleteConnection(editing.id)
      onRemoved(editing)
    } catch (error) {
      setRemoveError(error)
    } finally {
      setRemoving(false)
    }
  }

  return (
    <div className="p-6">
      {editing && confirming && (
        <div>
          <h1 id={titleId} className="text-lg font-semibold text-ink">
            {t('connection.remove_title', { server: editing.name })}
          </h1>
          <p className="mt-2 text-hay">
            {rich('connection.remove_body', {
              server: <span className="text-ink">{editing.name}</span>,
              host: <span className="font-mono text-sm">{shortHost(editing.url)}</span>,
            })}
          </p>
          {removeError !== null && (
            <p role="alert" className="mt-4 flex gap-2 rounded-lg border border-alarm/40 bg-alarm/10 p-3 text-[#ffc2c8]">
              <AlertIcon className="mt-0.5 shrink-0" />
              {errorText(removeError, t)}
            </p>
          )}
          <div className="mt-6 flex justify-end gap-2">
            <button ref={cancelRemove} type="button" className={buttonClass.secondary} onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </button>
            <button type="button" className={buttonClass.danger} onClick={remove} disabled={removing}>
              {removing ? t('connection.removing') : t('connection.remove')}
            </button>
          </div>
        </div>
      )}

      {/* Kept while confirming, so going back keeps what was typed. */}
      <div hidden={confirming}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 id={confirming ? undefined : titleId} className="text-lg font-semibold text-ink">
              {editing ? (
                <span className="flex items-center gap-2.5">
                  <ColorDot color={editing.color} size={12} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {t('connection.edit_title', { server: editing.name })}
                  </span>
                </span>
              ) : (
                t('connection.add_title')
              )}
            </h1>
            <p className="mt-1 text-hay">
              {editing ? (
                <span className="font-mono text-sm">{shortHost(editing.url)}</span>
              ) : (
                t('connection.add_intro')
              )}
            </p>
          </div>
          <button
            type="button"
            className={`${buttonClass.icon} -mt-1 -mr-2`}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <CloseIcon />
          </button>
        </div>
        <div className="mt-6">
          <ConnectionForm
            connections={connections}
            editing={editing ?? undefined}
            suggestedUrl={editing ? undefined : suggestedUrl}
            submitLabel={t('common.save')}
            busyLabel={t('common.saving')}
            save={(input) => (editing ? api.updateConnection(editing.id, input) : api.createConnection(input))}
            onSaved={(connection) => onSaved(connection, !editing)}
            onCancel={onClose}
            focusFirst
            extraActions={
              editing && (
                <button
                  ref={askRemove}
                  type="button"
                  className={`${buttonClass.quiet} -ml-2.5 hover:text-alarm`}
                  onClick={() => setConfirming(true)}
                >
                  <TrashIcon />
                  {t('connection.remove')}
                </button>
              )
            }
          />
        </div>
      </div>
    </div>
  )
}
