import { useCallback, useEffect, useState } from 'react'
import { Dashboard } from './components/Dashboard'
import { Logo } from './components/Logo'
import { Onboarding } from './components/Onboarding'
import { useToast } from './components/Toasts'
import { buttonClass } from './components/ui'
import { api, type Connection, type Health } from './lib/api'
import { errorText } from './lib/errors'
import { useI18n } from './lib/i18n'

type Boot =
  | { phase: 'loading' }
  | { phase: 'error'; error: unknown }
  | { phase: 'ready'; health: Health; connections: Connection[] }

/** Without a saved server only the welcome screen shows; with one, the dashboard. */
export default function App() {
  const notify = useToast()
  const { t } = useI18n()
  const [boot, setBoot] = useState<Boot>({ phase: 'loading' })
  const [attempt, setAttempt] = useState(0)
  // The welcome screen and the dashboard replaced each other because of
  // something the person did: focus goes to the start of what appeared.
  const [handoff, setHandoff] = useState(false)

  useEffect(() => {
    let current = true
    Promise.all([api.health(), api.connections()]).then(
      ([health, { connections }]) => {
        if (current) setBoot({ phase: 'ready', health, connections })
      },
      (error: unknown) => {
        if (current) setBoot({ phase: 'error', error })
      },
    )
    return () => {
      current = false
    }
  }, [attempt])

  const down = boot.phase === 'error'
  useEffect(() => {
    if (!down) return
    document.title = t('title.down')
    return () => {
      document.title = 'LlamaBarn'
    }
  }, [down, t])

  const setConnections = useCallback(
    (connections: Connection[]) => setBoot((current) => (current.phase === 'ready' ? { ...current, connections } : current)),
    [],
  )

  const reload = useCallback(async () => {
    try {
      const { connections } = await api.connections()
      setConnections(connections)
    } catch {
      // The next check tries again.
    }
  }, [setConnections])

  if (boot.phase === 'loading') {
    return (
      <p className="sr-only" role="status">
        {t('app.loading')}
      </p>
    )
  }

  if (boot.phase === 'error') {
    return (
      <main className="mx-auto max-w-xl px-4 pt-16">
        <Logo size={44} />
        <h1 className="mt-8 text-xl font-semibold text-ink">{t('app.down')}</h1>
        <p className="mt-2 text-hay">{errorText(boot.error, t)}</p>
        <button
          type="button"
          className={`${buttonClass.primary} mt-6`}
          onClick={() => {
            setBoot({ phase: 'loading' })
            setAttempt((n) => n + 1)
          }}
        >
          {t('common.try_again')}
        </button>
      </main>
    )
  }

  if (boot.connections.length === 0) {
    return (
      <Onboarding
        health={boot.health}
        focusOnStart={handoff}
        onCreated={(connection) => {
          setHandoff(true)
          setConnections([connection])
          notify('success', t('toast.added', { server: connection.name }))
        }}
        onImported={(connections) => {
          setHandoff(true)
          setConnections(connections)
        }}
      />
    )
  }

  return (
    <Dashboard
      health={boot.health}
      connections={boot.connections}
      focusOnStart={handoff}
      onConnectionsChange={(connections) => {
        if (connections.length === 0) setHandoff(true)
        setConnections(connections)
      }}
      onReload={reload}
    />
  )
}
