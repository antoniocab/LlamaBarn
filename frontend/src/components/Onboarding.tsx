import { useEffect, useRef } from 'react'
import { api, type Connection, type Health } from '../lib/api'
import { ConnectionForm } from './ConnectionForm'
import { Logo } from './Logo'

interface OnboardingProps {
  health: Health
  /** Move focus to the heading: the page changed because of something the person did. */
  focusOnStart?: boolean
  onCreated: (connection: Connection) => void
}

/** The whole page while no server is saved: nothing else works without one. */
export function Onboarding({ health, focusOnStart = false, onCreated }: OnboardingProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusOnStart) heading.current?.focus()
  }, [focusOnStart])

  return (
    <main className="mx-auto w-full max-w-xl px-4 pt-10 pb-16 sm:pt-16">
      <div className="flex items-center gap-3">
        <Logo size={44} />
        <p className="text-[1.625rem] leading-none font-semibold tracking-[-0.01em]">
          <span className="text-ink">Llama</span>
          <span className="text-ember">Barn</span>
        </p>
      </div>

      <h1
        ref={heading}
        tabIndex={-1}
        className="mt-10 text-[1.75rem] leading-tight font-semibold text-ink focus:outline-none"
      >
        Welcome to LlamaBarn
      </h1>
      <p className="mt-2 text-hay">
        Connect the Ollama server you want to manage. You can add more servers later and switch between them from the
        top bar.
      </p>

      <div className="mt-8 rounded-2xl border border-rail bg-stall p-5 sm:p-7">
        <ConnectionForm
          connections={[]}
          suggestedUrl={health.local_ollama_url}
          submitLabel="Save & Continue"
          busyLabel="Saving…"
          save={api.createConnection}
          onSaved={onCreated}
        />
      </div>

      <p className="mt-6 text-xs text-hay-dim">LlamaBarn {health.app_version}</p>
    </main>
  )
}
