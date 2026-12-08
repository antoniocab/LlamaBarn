import { act, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import App from '../App'
import { ToastProvider } from '../components/Toasts'
import { ExpertModeProvider } from '../lib/expertMode'
import { I18nProvider } from '../lib/i18n'

interface AppOptions {
  /** A language to start in; by default it is detected, as in the browser. */
  locale?: string
  /** Start in expert mode; by default the saved choice, else off. */
  expert?: boolean
}

/** The whole app as main.tsx mounts it (without StrictMode, which runs every effect twice). */
export function renderApp({ locale, expert }: AppOptions = {}) {
  const user = userEvent.setup()
  const view = render(
    <I18nProvider locale={locale}>
      <ExpertModeProvider expert={expert}>
        <ToastProvider>
          <App />
        </ToastProvider>
      </ExpertModeProvider>
    </I18nProvider>,
  )
  return { user, ...view }
}

/**
 * With fake timers: move the clock on, then let the requests, renders and
 * effects that it set off finish.
 */
export async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  for (let round = 0; round < 3; round++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}
