import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { APP_VERSION, fakeBackend, reply } from './test/backend'
import { gpu, laptop, localModel, workstation } from './test/data'
import { advance, renderApp } from './test/render'

const switcher = () => screen.getByRole('button', { name: /change server$/ })
const serverList = () => screen.getByRole('list', { name: 'Ollama servers' })
/** A server's row in the open server menu. */
const row = (name: string) =>
  within(serverList())
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .closest('li') as HTMLElement
/** A notification, found among the notifications (screen readers get a copy elsewhere). */
const notification = async (text: string) =>
  within(await screen.findByRole('region', { name: 'Notifications' })).findByText(text)

describe('with no server saved', () => {
  it('shows only the welcome screen, and asks no Ollama server for anything', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend()
    renderApp()
    await advance()
    expect(screen.getByRole('heading', { level: 1, name: 'Welcome to LlamaBarn' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save & Continue' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Models' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'In memory' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Pull/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /change server/ })).not.toBeInTheDocument()

    // Nothing polls in the background either.
    await advance(60_000)
    expect(backend.requests()).toEqual(['GET /api/health', 'GET /api/connections'])
  })

  it('opens the dashboard of the first server once it is saved', async () => {
    const backend = fakeBackend()
    const { user } = renderApp()
    await user.type(await screen.findByLabelText('Name'), 'GPU Server')
    await user.click(screen.getByRole('button', { name: 'Use http://localhost:11434' }))
    await user.click(screen.getByRole('button', { name: 'Save & Continue' }))

    expect(await screen.findByRole('heading', { name: 'Models' })).toBeInTheDocument()
    const [saved] = backend.connections
    expect(saved).toMatchObject({ name: 'GPU Server', url: 'http://localhost:11434', color: 'orange' })
    expect(switcher()).toHaveAccessibleName(/^GPU Server/)
    expect(screen.getByRole('main')).toHaveFocus()
    await waitFor(() =>
      expect(backend.calls).toContainEqual(
        expect.objectContaining({ path: '/api/models', query: { connection_id: saved.id } }),
      ),
    )
  })

  it('returns to the welcome screen once the last server is removed', async () => {
    const backend = fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Edit GPU Server' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit GPU Server' })
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(screen.getByRole('dialog', { name: 'Remove GPU Server?' })).toHaveTextContent(
      'Nothing changes on that machine',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    expect(await screen.findByRole('heading', { name: 'Welcome to LlamaBarn' })).toHaveFocus()
    expect(backend.connections).toEqual([])
    expect(screen.queryByRole('button', { name: /Pull/ })).not.toBeInTheDocument()
  })
})

describe('the server menu', () => {
  it('lists every server with its color, address and whether it answers', async () => {
    const backend = fakeBackend([gpu, laptop, workstation])
    backend.server(workstation.id, { online: false })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await waitFor(() => expect(within(row('Workstation')).getByText('Offline')).toBeInTheDocument())

    expect(within(row('GPU Server')).getByText('Online')).toBeInTheDocument()
    expect(within(row('GPU Server')).getByText('192.168.1.50:11434')).toBeInTheDocument()
    expect(within(row('Laptop')).getByText('192.168.1.60:11434')).toBeInTheDocument()
    expect(within(row('GPU Server')).getByRole('button', { name: /^GPU Server/ })).toHaveAttribute('aria-current', 'true')
    expect(within(row('Laptop')).getByRole('button', { name: /^Laptop/ })).not.toHaveAttribute('aria-current')
    // Wake Server for a server that is off and can be woken, only.
    expect(within(row('Workstation')).getByRole('button', { name: /^Wake Server/ })).toBeInTheDocument()
    expect(within(row('GPU Server')).queryByRole('button', { name: /^Wake Server/ })).not.toBeInTheDocument()
  })

  it('switches to another server, and remembers it', async () => {
    const backend = fakeBackend([gpu, laptop])
    backend.server(gpu.id, { models: [localModel('qwen3:32b')] })
    backend.server(laptop.id, { models: [localModel('llama3.2:3b', { family: 'llama' })] })
    const { user } = renderApp()
    expect(await screen.findByText('qwen3:32b')).toBeInTheDocument()
    expect(document.title).toBe('GPU Server – LlamaBarn')

    await user.click(switcher())
    await user.click(within(serverList()).getByRole('button', { name: /^Laptop/ }))
    expect(await screen.findByText('llama3.2:3b')).toBeInTheDocument()
    expect(screen.queryByText('qwen3:32b')).not.toBeInTheDocument()
    expect(switcher()).toHaveAccessibleName(/^Laptop/)
    expect(document.title).toBe('Laptop – LlamaBarn')
    expect(localStorage.getItem('llamabarn:connection')).toBe(laptop.id)
    expect(backend.calls).toContainEqual(expect.objectContaining({ path: '/api/models', query: { connection_id: 'laptop' } }))
  })

  it('opens on the server chosen last time', async () => {
    localStorage.setItem('llamabarn:connection', laptop.id)
    fakeBackend([gpu, laptop])
    renderApp()
    await waitFor(() => expect(switcher()).toHaveAccessibleName(/^Laptop/))
  })

  it('adds a server, refusing one that is already there', async () => {
    const backend = fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Add Connection' }))
    const dialog = screen.getByRole('dialog', { name: 'Add an Ollama server' })
    expect(within(dialog).getByLabelText('Name')).toHaveFocus()

    await user.type(within(dialog).getByLabelText('Name'), 'Laptop')
    await user.type(within(dialog).getByLabelText('Ollama URL'), 'http://192.168.1.50:11434/')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByText('This server is already added as “GPU Server”.')).toBeInTheDocument()
    expect(backend.count('POST', '/api/connections')).toBe(0)

    await user.clear(within(dialog).getByLabelText('Ollama URL'))
    await user.type(within(dialog).getByLabelText('Ollama URL'), 'http://192.168.1.60:11434')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(switcher()).toHaveAccessibleName(/^Laptop/))
    expect(dialog).not.toBeVisible()
    expect(backend.connections.map((connection) => connection.name)).toEqual(['GPU Server', 'Laptop'])
    expect(await notification('Added Laptop')).toBeVisible()
  })

  it('edits a server', async () => {
    const backend = fakeBackend([gpu, laptop])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Edit Laptop' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit Laptop' })
    expect(within(dialog).getByLabelText('Ollama URL')).toHaveValue(laptop.url)

    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'Old Laptop')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await notification('Saved Old Laptop')).toBeVisible()
    expect(backend.connections[1]).toMatchObject({ id: laptop.id, name: 'Old Laptop' })
    await user.click(switcher())
    expect(within(serverList()).getByRole('button', { name: /^Old Laptop/ })).toBeInTheDocument()
  })
})

describe('a server that does not answer', () => {
  it('shows why, and hides what needs the server', async () => {
    const backend = fakeBackend([workstation])
    backend.server(workstation.id, { online: false })
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Workstation is offline' })).toBeInTheDocument()
    expect(screen.getByText('Connection refused by 192.168.1.70:11434.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Wake Server' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Pull model' })).not.toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(backend.count('GET', '/api/models')).toBe(0)
  })

  it('without a MAC address, offers Retry and says how to wake it from here', async () => {
    const backend = fakeBackend([laptop])
    backend.server(laptop.id, { online: false })
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Laptop is offline' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Wake/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Add the machine’s MAC address to this connection/)).toBeInTheDocument()
  })

  it('shows the models once Retry finds the server', async () => {
    const backend = fakeBackend([laptop])
    backend.server(laptop.id, { online: false, models: [localModel('llama3.2:3b')] })
    const { user } = renderApp()
    await screen.findByRole('heading', { name: 'Laptop is offline' })
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Laptop is still offline.')).toBeInTheDocument()

    backend.server(laptop.id, { online: true })
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('llama3.2:3b')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pull model' })).toBeEnabled()
  })

  it('goes offline when a request finds the server gone', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    await screen.findByText('qwen3:8b')
    backend.server(gpu.id, { online: false })
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByRole('heading', { name: 'GPU Server is offline' })).toBeInTheDocument()
  })
})

describe('actions name the server they act on', () => {
  it('pulling', async () => {
    fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Pull model' }))
    expect(screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })).toBeVisible()
  })

  it('deleting a model', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Delete qwen3:8b' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete qwen3:8b from GPU Server?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await notification('Deleted qwen3:8b from GPU Server')).toBeVisible()
    expect(backend.calls).toContainEqual({
      method: 'DELETE',
      path: '/api/models',
      query: { connection_id: 'gpu' },
      body: { model: 'qwen3:8b' },
    })
  })

  it('configuring a model', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Configure qwen3:8b' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/^on/)).toHaveTextContent('on GPU Server')
  })
})

describe('Open in Chat', () => {
  const chatty = { ...gpu, chat_url: 'http://192.168.1.50:3000/?models={model}' }

  it('links each model to the server’s chat app', async () => {
    const backend = fakeBackend([chatty])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    renderApp()
    const link = await screen.findByRole('link', { name: 'Open in Chat: qwen3:8b (new tab)' })
    expect(link).toHaveAttribute('href', 'http://192.168.1.50:3000/?models=qwen3%3A8b')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('is offered after saving a variant', async () => {
    const backend = fakeBackend([chatty])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Configure qwen3:8b' }))
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Save variant' }))

    const notifications = await screen.findByRole('region', { name: 'Notifications' })
    await waitFor(() => expect(notifications).toHaveTextContent('Saved qwen3:8b-tuned on GPU Server'))
    expect(within(notifications).getByRole('link', { name: 'Open in Chat: qwen3:8b-tuned (new tab)' })).toHaveAttribute(
      'href',
      'http://192.168.1.50:3000/?models=qwen3%3A8b-tuned',
    )
    expect(backend.calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        path: '/api/models/tune',
        query: { connection_id: 'gpu' },
        body: expect.objectContaining({ model: 'qwen3:8b', name: 'qwen3:8b-tuned' }),
      }),
    )
  })

  it('is not offered without a chat URL', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Configure qwen3:8b' }))
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Save variant' }))
    expect(await notification('Saved qwen3:8b-tuned on GPU Server')).toBeVisible()
    expect(screen.queryByRole('link', { name: /Open in Chat/ })).not.toBeInTheDocument()
  })
})

describe('when the LlamaBarn server is down', () => {
  it('says so and tries again on request', async () => {
    const backend = fakeBackend([gpu])
    backend.on('GET', '/api/health', () => reply(503, { detail: 'Starting up' }))
    const { user } = renderApp()
    expect(await screen.findByRole('heading', { name: 'LlamaBarn isn’t answering' })).toBeInTheDocument()
    expect(screen.getByText('Starting up')).toBeInTheDocument()

    backend.on('GET', '/api/health', () => ({
      status: 'ok',
      app_version: APP_VERSION,
      connections: 1,
      local_ollama_url: 'http://localhost:11434',
    }))
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Models' })).toBeInTheDocument()
  })
})
