import { act, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import App from '../App'
import { ToastProvider } from '../components/Toasts'

/** The whole app as main.tsx mounts it (without StrictMode, which runs every effect twice). */
export function renderApp() {
  const user = userEvent.setup()
  const view = render(
    <ToastProvider>
      <App />
    </ToastProvider>,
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
