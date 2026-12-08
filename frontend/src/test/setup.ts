import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// jsdom has <dialog> but not its methods: enough of them for the components.
if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.open) return
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
}

// jsdom knows the popover attribute only to hide the element. The polyfill
// that the app loads in browsers without popovers supplies the rest here too;
// an open popover shows again.
await import('@oddbird/popover-polyfill')
const popoverStyle = document.createElement('style')
popoverStyle.textContent = '[popover].\\:popover-open { display: block; }'
document.head.append(popoverStyle)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  localStorage.clear()
  document.documentElement.removeAttribute('lang')
})
