import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import en from './locales/en.json'
import { fakeBackend } from './test/backend'
import { gpu, laptop, localModel } from './test/data'
import { renderApp } from './test/render'

/** The palette, in English or in Spanish. */
const palette = () => screen.getByRole('dialog', { name: /^(Command palette|Paleta de comandos)$/ })
const search = () => within(palette()).getByRole('combobox', { name: 'Search commands, servers and models' })
const options = () => within(palette()).queryAllByRole('option')
/** What each option shown says, without its hints. */
const labels = () => options().map((option) => option.children[1].textContent)
const selected = () => options().find((option) => option.getAttribute('aria-selected') === 'true')
const switcher = () => screen.getByRole('button', { name: /change server$/ })

/** Ctrl+K, as a key press that tells whether the page kept it from the browser. */
const pressShortcut = (keys: Partial<KeyboardEventInit> = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'k', code: 'KeyK', ctrlKey: true, ...keys })

function twoServers() {
  const backend = fakeBackend([gpu, laptop])
  backend.server(gpu.id, { models: [localModel('qwen3:8b'), localModel('gemma3:4b', { family: 'gemma3' })] })
  backend.server(laptop.id, { models: [localModel('llama3.2:3b', { family: 'llama' })] })
  return backend
}

/** The dashboard of the GPU server, its models listed, then the palette opened with Ctrl+K. */
async function openPalette(options?: Parameters<typeof renderApp>[0]) {
  const view = renderApp(options)
  await within(await screen.findByRole('table')).findByText('qwen3:8b')
  await view.user.keyboard('{Control>}k{/Control}')
  await within(palette()).findByRole('option', { name: /^qwen3:8b/ })
  return view
}

describe('the command palette', () => {
  it('opens with Ctrl+K or from the top bar, and closes with Esc or the same keys', async () => {
    twoServers()
    const { user } = renderApp()
    await within(await screen.findByRole('table')).findByText('qwen3:8b')
    const button = screen.getByRole('button', { name: 'Command palette (Ctrl+K)' })
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Control+K')
    expect(button).toHaveTextContent('Ctrl+K')

    // The keys open it instead of doing what the browser would.
    expect(pressShortcut()).toBe(false)
    expect(palette()).toBeVisible()
    await waitFor(() => expect(search()).toHaveFocus())
    expect(search()).toHaveAttribute('aria-expanded', 'true')
    expect(within(palette()).getByText(en['palette.help'])).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()

    await user.click(button)
    expect(palette()).toBeVisible()
    await user.keyboard('{Control>}k{/Control}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
  })

  it('leaves other key combinations alone', async () => {
    twoServers()
    renderApp()
    await within(await screen.findByRole('table')).findByText('qwen3:8b')
    expect(pressShortcut({ shiftKey: true })).toBe(true)
    expect(pressShortcut({ altKey: true })).toBe(true)
    expect(pressShortcut({ ctrlKey: false, metaKey: true })).toBe(true)
    expect(pressShortcut({ key: 'j', code: 'KeyJ' })).toBe(true)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()

    // A keyboard without Latin letters: the K key all the same.
    expect(pressShortcut({ key: 'л' })).toBe(false)
    expect(palette()).toBeVisible()
  })

  it('lists the servers, the actions and the models of the server shown', async () => {
    await (twoServers(), openPalette())
    expect(within(palette()).getByRole('listbox')).toHaveAccessibleName('Command palette')
    const group = (name: string) =>
      within(within(palette()).getByRole('group', { name })).getAllByRole('option').map((option) => option.children[1].textContent)
    expect(group('Servers')).toEqual(['All servers', 'GPU Server', 'Laptop'])
    expect(group('Actions')).toEqual([
      'Pull a model to GPU Server…',
      'Add a connection…',
      'Refresh now',
      'Turn on expert mode',
      'Language: Español',
    ])
    expect(group('Models on GPU Server')).toEqual(['qwen3:8b', 'gemma3:4b'])
    // The server shown is marked, with whether each one answers.
    expect(within(palette()).getByRole('option', { name: /^GPU Server/ })).toHaveTextContent(/Online.*Current$/)
    expect(within(palette()).getByRole('option', { name: /^Laptop/ })).not.toHaveTextContent('Current')
    expect(within(palette()).getByText('Español')).toHaveAttribute('lang', 'es')
  })

  it('filters as it is typed, and says what is left', async () => {
    const { user } = await (twoServers(), openPalette())
    await user.type(search(), 'gem')
    expect(labels()).toEqual(['gemma3:4b'])
    expect(within(palette()).getByRole('status')).toHaveTextContent('1 result')

    // Every word counts, in any order, by the server's address too.
    await user.clear(search())
    await user.type(search(), '192.168.1.60')
    expect(labels()).toEqual(['Laptop'])
    await user.clear(search())
    await user.type(search(), 'now refresh')
    expect(labels()).toEqual(['Refresh now'])

    await user.clear(search())
    await user.type(search(), 'zzz')
    expect(options()).toEqual([])
    expect(within(palette()).getAllByText('Nothing matches “zzz”.')[0]).toBeVisible()
    expect(search()).not.toHaveAttribute('aria-activedescendant')
  })

  it('moves with the arrows, around the ends, and chooses with Enter: a model opens its tuner', async () => {
    const { user } = await (twoServers(), openPalette())
    expect(selected()).toHaveTextContent(/^All servers/)
    expect(search()).toHaveAttribute('aria-activedescendant', selected()?.id)
    await user.keyboard('{ArrowDown}')
    expect(selected()).toHaveTextContent(/^GPU Server/)
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(selected()).toHaveTextContent(/^gemma3:4b/)
    expect(search()).toHaveAttribute('aria-activedescendant', selected()?.id)
    expect(search()).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    const tuner = await screen.findByRole('dialog', { name: /^Configure\s*gemma3:4b$/ })
    expect(await within(tuner).findByLabelText('Context length')).toBeInTheDocument()
  })

  it('chooses with a click too', async () => {
    const { user } = await (twoServers(), openPalette())
    await user.click(within(palette()).getByRole('option', { name: /^qwen3:8b/ }))
    expect(await screen.findByRole('dialog', { name: /^Configure\s*qwen3:8b$/ })).toBeVisible()
  })

  it('switches to another server, or to the overview of every server', async () => {
    const { user } = await (twoServers(), openPalette())
    await user.type(search(), 'lap{Enter}')
    expect(await within(screen.getByRole('table')).findByText('llama3.2:3b')).toBeInTheDocument()
    expect(switcher()).toHaveAccessibleName(/^Laptop/)
    expect(screen.getByRole('main')).toHaveFocus()

    await user.keyboard('{Control>}k{/Control}')
    // The models listed are the new server's.
    expect(await within(palette()).findByRole('group', { name: 'Models on Laptop' })).toBeInTheDocument()
    await user.type(search(), 'all servers{Enter}')
    expect(await screen.findByRole('heading', { level: 2, name: 'All servers' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it('opens a model’s tuner from the overview, on the server it is on', async () => {
    twoServers()
    localStorage.setItem('llamabarn:view', 'fleet')
    const { user } = renderApp()
    await screen.findByRole('heading', { level: 2, name: 'All servers' })
    await user.keyboard('{Control>}k{/Control}')
    expect(within(palette()).getByRole('option', { name: /^All servers/ })).toHaveTextContent(/Current$/)
    await user.click(await within(palette()).findByRole('option', { name: /^gemma3:4b/ }))

    expect(await screen.findByRole('dialog', { name: /^Configure\s*gemma3:4b$/ })).toBeVisible()
    expect(screen.queryByRole('heading', { level: 2, name: 'All servers' })).not.toBeInTheDocument()
    expect(switcher()).toHaveAccessibleName(/^GPU Server/)
  })

  it('pulls a model, adds a connection and refreshes', async () => {
    const backend = twoServers()
    const { user } = await openPalette()
    await user.type(search(), 'pull{Enter}')
    const pull = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    expect(pull).toBeVisible()
    expect(within(pull).getByLabelText('Model name')).toHaveFocus()
    // Over another dialog, the keys are the browser's.
    expect(pressShortcut()).toBe(true)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    await user.click(within(pull).getByRole('button', { name: 'Close' }))

    await user.keyboard('{Control>}k{/Control}')
    await user.type(search(), 'add{Enter}')
    const editor = screen.getByRole('dialog', { name: 'Add an Ollama server' })
    expect(within(editor).getByLabelText('Name')).toHaveFocus()
    await user.click(within(editor).getByRole('button', { name: 'Cancel' }))

    const statuses = backend.count('GET', '/api/connections/status')
    const lists = backend.count('GET', '/api/models')
    await user.keyboard('{Control>}k{/Control}')
    await user.type(search(), 'refresh{Enter}')
    await waitFor(() => expect(backend.count('GET', '/api/connections/status')).toBe(statuses + 1))
    await waitFor(() => expect(backend.count('GET', '/api/models')).toBeGreaterThan(lists))
  })

  it('turns expert mode on and off, and changes the language', async () => {
    const { user } = await (twoServers(), openPalette())
    await user.type(search(), 'expert{Enter}')
    expect(screen.getByRole('switch', { name: 'Expert mode' })).toBeChecked()

    await user.keyboard('{Control>}k{/Control}')
    expect(within(palette()).queryByText(en['palette.help'])).not.toBeInTheDocument()
    await user.type(search(), 'expert{Enter}')
    expect(screen.getByRole('switch', { name: 'Expert mode' })).not.toBeChecked()

    await user.keyboard('{Control>}k{/Control}')
    await user.type(search(), 'language{Enter}')
    expect(await screen.findByRole('switch', { name: 'Modo experto' })).toBeInTheDocument()
    expect(document.documentElement).toHaveAttribute('lang', 'es')

    // In Spanish, accents don't have to be typed.
    await user.keyboard('{Control>}k{/Control}')
    const busqueda = screen.getByRole('combobox', { name: 'Buscar comandos, servidores y modelos' })
    await user.type(busqueda, 'anadir')
    expect(labels()).toEqual(['Añadir una conexión…'])
    await user.clear(busqueda)
    await user.type(busqueda, 'idioma')
    expect(labels()).toEqual(['Idioma: English'])
  })

  it('offers no pull and no models for a server that doesn’t answer', async () => {
    const backend = twoServers()
    backend.server(gpu.id, { online: false })
    const { user } = renderApp()
    await screen.findByRole('heading', { name: 'GPU Server is offline' })
    await user.keyboard('{Control>}k{/Control}')
    expect(labels()).toEqual([
      'All servers',
      'GPU Server',
      'Laptop',
      'Add a connection…',
      'Refresh now',
      'Turn on expert mode',
      'Language: Español',
    ])
    expect(backend.count('GET', '/api/models')).toBe(0)
  })

  it('uses ⌘K on Apple devices, where Ctrl+K edits text', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    twoServers()
    renderApp()
    await within(await screen.findByRole('table')).findByText('qwen3:8b')
    const button = screen.getByRole('button', { name: 'Command palette (⌘K)' })
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Meta+K')

    expect(pressShortcut()).toBe(true)
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument()
    expect(pressShortcut({ ctrlKey: false, metaKey: true })).toBe(false)
    expect(palette()).toBeVisible()
  })

  it('in Spanish', async () => {
    twoServers()
    const { user } = renderApp({ locale: 'es' })
    await within(await screen.findByRole('table')).findByText('qwen3:8b')
    await user.click(screen.getByRole('button', { name: 'Paleta de comandos (Ctrl+K)' }))
    const dialog = screen.getByRole('dialog', { name: 'Paleta de comandos' })
    expect(within(dialog).getByRole('combobox')).toHaveAttribute('placeholder', 'Escribe un comando, un servidor o un modelo…')
    expect(await within(dialog).findByRole('group', { name: 'Modelos en GPU Server' })).toBeInTheDocument()
    expect(within(dialog).getByRole('group', { name: 'Acciones' })).toHaveTextContent('Descargar un modelo en GPU Server…')
    expect(within(dialog).getByRole('option', { name: /^Todos los servidores/ })).toBeInTheDocument()
    await user.type(within(dialog).getByRole('combobox'), 'xyz')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Nada coincide con «xyz».')
  })
})
