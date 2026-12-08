// Copying text for the person, also where the Async Clipboard API is missing:
// LlamaBarn usually runs on another machine of the network over plain HTTP,
// and browsers only offer navigator.clipboard on HTTPS and localhost.

/** Copy `text`. Resolves to whether it reached the clipboard. Call it from a click. */
export async function copyText(text: string): Promise<boolean> {
  // Without the API, the older way has to run now, inside the click.
  if (!navigator.clipboard?.writeText) return copyWithSelection(text)
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return copyWithSelection(text)
  }
}

/** The deprecated execCommand('copy'), from a hidden field that is selected for a moment. */
function copyWithSelection(text: string): boolean {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0'
  // Inside the open dialog, if any: the rest of the page is inert, and a field there can't be selected.
  const host = previousFocus?.closest('dialog') ?? document.body
  host.append(field)
  field.select()
  try {
    return typeof document.execCommand === 'function' && document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    previousFocus?.focus({ preventScroll: true })
  }
}
