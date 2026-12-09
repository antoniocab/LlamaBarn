import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MODELS_POLL_MS } from './components/NodeView'
import { fakeBackend, reply, type FakeBackend } from './test/backend'
import { gpu, laptop, localModel, runningModel } from './test/data'
import { advance, renderApp } from './test/render'

/** A notification, found among the notifications (screen readers get a copy elsewhere). */
const notification = async (text: string, region = 'Notifications') =>
  within(await screen.findByRole('region', { name: region })).findByText(text)

const table = () => screen.getByRole('table')

function setVisibility(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('loading a model into memory', () => {
  it('loads it for the time chosen, then shows it in memory', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b'), localModel('gemma3:4b', { family: 'gemma3' })] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Load qwen3:8b' }))
    const choices = screen.getByRole('list', { name: 'Keep in memory for' })
    expect(within(choices).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '5 minutes',
      '30 minutes',
      '1 hour',
      'Until unloaded',
    ])
    await user.click(within(choices).getByRole('button', { name: '30 minutes' }))

    expect(await notification('Loaded qwen3:8b on GPU Server')).toBeVisible()
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: '/api/load',
      query: { connection_id: 'gpu' },
      body: { model: 'qwen3:8b', keep_alive: '30m' },
    })
    // What is in memory is asked again, and the model is listed there.
    const memory = screen.getByRole('region', { name: 'In memory' })
    await waitFor(() => expect(within(memory).getByText('qwen3:8b')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Load qwen3:8b' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Load gemma3:4b' })).toBeEnabled()
    // Its button is gone: focus is on the list it joined.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'In memory' })).toHaveFocus())
  })

  it('says it is loading, keeping the focus, until Ollama is done', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    let finish = () => {}
    backend.on('POST', '/api/load', () => new Promise((resolve) => (finish = () => resolve({ status: 'loaded' }))))
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Load qwen3:8b' }))
    await user.click(screen.getByRole('button', { name: '5 minutes' }))

    const busy = await screen.findByRole('button', { name: 'Loading qwen3:8b…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(busy).toHaveFocus()
    await user.click(busy)
    expect(screen.queryByRole('list', { name: 'Keep in memory for' })).not.toBeInTheDocument()
    expect(backend.count('POST', '/api/load')).toBe(1)

    finish()
    expect(await notification('Loaded qwen3:8b on GPU Server')).toBeVisible()
    expect(await screen.findByRole('button', { name: 'Load qwen3:8b' })).not.toHaveAttribute('aria-disabled')
  })

  it('keeps it loaded until it is unloaded', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Load qwen3:8b' }))
    await user.click(screen.getByRole('button', { name: 'Until unloaded' }))
    await notification('Loaded qwen3:8b on GPU Server')
    expect(backend.calls).toContainEqual(
      expect.objectContaining({ path: '/api/load', body: { model: 'qwen3:8b', keep_alive: -1 } }),
    )
  })

  it('says why it couldn’t', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    backend.on('POST', '/api/load', () => reply(500, { detail: 'model requires more system memory than is available' }))
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Load qwen3:8b' }))
    await user.click(screen.getByRole('button', { name: '5 minutes' }))
    expect(
      await notification(
        'Couldn’t load qwen3:8b on GPU Server: model requires more system memory than is available',
      ),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Load qwen3:8b' })).toBeEnabled()
  })

  it('is not offered for a model already in memory, nor for a cloud model', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, {
      models: [
        localModel('qwen3:8b'),
        localModel('gpt-oss:120b-cloud', { remote_host: 'https://ollama.com:443', size: 384 }),
        localModel('gemma3:4b', { family: 'gemma3' }),
      ],
      running: [runningModel('qwen3:8b')],
    })
    renderApp()
    await screen.findByRole('button', { name: 'Load gemma3:4b' })
    await waitFor(() => expect(within(table()).getByText('In memory')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Load qwen3:8b' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Load gpt-oss:120b-cloud' })).not.toBeInTheDocument()
  })

  it('in Spanish', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: 'Cargar qwen3:8b' }))
    const choices = screen.getByRole('list', { name: 'Mantener en memoria durante' })
    expect(within(choices).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '5 minutos',
      '30 minutos',
      '1 hora',
      'Hasta que lo liberes',
    ])
    await user.click(within(choices).getByRole('button', { name: '1 hora' }))
    expect(await notification('qwen3:8b cargado en GPU Server', 'Notificaciones')).toBeVisible()
    expect(backend.calls).toContainEqual(expect.objectContaining({ path: '/api/load', body: { model: 'qwen3:8b', keep_alive: '1h' } }))
  })
})

describe('the model list', () => {
  it('is refreshed in the background, every 30 seconds', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    renderApp()
    await advance()
    expect(within(table()).getByText('qwen3:8b')).toBeInTheDocument()
    const asked = backend.count('GET', '/api/models')

    // Another app pulls a model.
    backend.server(gpu.id, { models: [localModel('qwen3:8b'), localModel('gemma3:4b', { family: 'gemma3' })] })
    await advance(MODELS_POLL_MS - 1000)
    expect(backend.count('GET', '/api/models')).toBe(asked)
    await advance(1000)
    expect(backend.count('GET', '/api/models')).toBe(asked + 1)
    expect(within(table()).getByText('gemma3:4b')).toBeInTheDocument()

    await advance(MODELS_POLL_MS)
    expect(backend.count('GET', '/api/models')).toBe(asked + 2)
  })

  it('is not refreshed while the page is hidden, and is as soon as it shows again', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    renderApp()
    await advance()
    const asked = backend.count('GET', '/api/models')

    setVisibility('hidden')
    await advance(MODELS_POLL_MS * 4)
    expect(backend.count('GET', '/api/models')).toBe(asked)

    setVisibility('visible')
    await advance()
    expect(backend.count('GET', '/api/models')).toBe(asked + 1)
  })

  it('is not asked of a server that is offline', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { online: false })
    renderApp()
    await advance()
    expect(screen.getByRole('heading', { name: 'GPU Server is offline' })).toBeInTheDocument()
    await advance(MODELS_POLL_MS * 3)
    expect(backend.count('GET', '/api/models')).toBe(0)
  })

  it('never has two requests for it under way', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    renderApp()
    await advance()
    const asked = backend.count('GET', '/api/models')

    // A slow answer: the next turn comes while it is still under way.
    let answer: (() => void) | null = null
    backend.on('GET', '/api/models', () => new Promise((resolve) => (answer = () => resolve({ models: [], total_size: 0 }))))
    await advance(MODELS_POLL_MS)
    expect(backend.count('GET', '/api/models')).toBe(asked + 1)
    await advance(MODELS_POLL_MS)
    expect(backend.count('GET', '/api/models')).toBe(asked + 1)
    answer!()
    await advance()
  })
})

describe('replacing a model that is in memory', () => {
  it('unloads it, so that its next use loads the new settings', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')], running: [runningModel('qwen3:8b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Configure qwen3:8b' }))
    const dialog = screen.getByRole('dialog')
    const name = await within(dialog).findByRole('textbox', { name: 'Save as' })
    await user.clear(name)
    await user.type(name, 'qwen3:8b')
    expect(name).toHaveAccessibleDescription(/It’s loaded in memory now/)
    await user.click(within(dialog).getByRole('button', { name: 'Replace model' }))

    expect(
      await notification(
        'Saved qwen3:8b on GPU Server. It was unloaded from memory, so its next use loads the new settings.',
      ),
    ).toBeVisible()
    const tune = backend.calls.findIndex((call) => call.path === '/api/models/tune')
    const unload = backend.calls.findIndex((call) => call.path === '/api/unload')
    expect(tune).toBeGreaterThan(-1)
    expect(unload).toBeGreaterThan(tune)
    expect(backend.calls[unload]).toMatchObject({ query: { connection_id: 'gpu' }, body: { model: 'qwen3:8b' } })
    await waitFor(() =>
      expect(within(screen.getByRole('region', { name: 'In memory' })).queryByText('qwen3:8b')).not.toBeInTheDocument(),
    )
  })

  it('leaves the memory alone when the replaced model isn’t loaded', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')], running: [runningModel('gemma3:4b')] })
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Configure qwen3:8b' }))
    const dialog = screen.getByRole('dialog')
    const name = await within(dialog).findByRole('textbox', { name: 'Save as' })
    await user.clear(name)
    await user.type(name, 'qwen3:8b')
    await user.click(within(dialog).getByRole('button', { name: 'Replace model' }))
    expect(await notification('Saved qwen3:8b on GPU Server')).toBeVisible()
    expect(backend.count('POST', '/api/unload')).toBe(0)
  })
})

describe('deleting a model that is in memory', () => {
  const deleteDialog = () => screen.getByRole('dialog', { name: 'Delete qwen3:8b from GPU Server?' })

  it('unloads it first, by the name Ollama lists it under in memory', async () => {
    const backend = fakeBackend([gpu])
    // In memory under other letters than on disk: Ollama takes both as the same model.
    backend.server(gpu.id, { models: [localModel('qwen3:8b')], running: [runningModel('Qwen3:8B')] })
    const { user } = renderApp()
    await within(await screen.findByRole('region', { name: 'In memory' })).findByText('Qwen3:8B')
    await user.click(screen.getByRole('button', { name: 'Delete qwen3:8b' }))
    expect(deleteDialog()).toHaveTextContent('It is unloaded from memory first.')
    await user.click(within(deleteDialog()).getByRole('button', { name: 'Delete' }))
    expect(await notification('Deleted qwen3:8b from GPU Server')).toBeVisible()

    const unload = backend.calls.findIndex((call) => call.path === '/api/unload')
    const remove = backend.calls.findIndex((call) => call.method === 'DELETE' && call.path === '/api/models')
    expect(unload).toBeGreaterThan(-1)
    expect(remove).toBeGreaterThan(unload)
    expect(backend.calls[unload]).toMatchObject({ query: { connection_id: 'gpu' }, body: { model: 'Qwen3:8B' } })
    expect(backend.calls[remove]).toMatchObject({ body: { model: 'qwen3:8b' } })
  })

  it('unloads nothing when it isn’t in memory', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')], running: [runningModel('gemma3:4b')] })
    const { user } = renderApp()
    await within(await screen.findByRole('region', { name: 'In memory' })).findByText('gemma3:4b')
    await user.click(screen.getByRole('button', { name: 'Delete qwen3:8b' }))
    expect(deleteDialog()).not.toHaveTextContent('It is unloaded from memory first.')
    await user.click(within(deleteDialog()).getByRole('button', { name: 'Delete' }))
    expect(await notification('Deleted qwen3:8b from GPU Server')).toBeVisible()
    expect(backend.count('POST', '/api/unload')).toBe(0)
  })
})

describe('looking at the memory again after an unload', () => {
  /** How many times the app asked the GPU server what it has in memory. */
  const gpuReads = (backend: FakeBackend) =>
    backend.calls.filter((call) => call.path === '/api/ps' && call.query.connection_id === gpu.id).length

  /** Show the laptop instead, from the server menu. */
  async function showLaptop() {
    fireEvent.click(screen.getByRole('button', { name: /change server$/ }))
    fireEvent.click(within(screen.getByRole('list', { name: 'Ollama servers' })).getByRole('button', { name: /^Laptop/ }))
    await advance()
    expect(screen.getByRole('button', { name: /change server$/ })).toHaveAccessibleName(/^Laptop/)
  }

  it('looks once more a moment later, but not once another server is shown', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend([gpu, laptop])
    backend.server(gpu.id, {
      models: [localModel('qwen3:8b'), localModel('gemma3:4b')],
      running: [runningModel('qwen3:8b'), runningModel('gemma3:4b')],
    })
    renderApp()
    await advance()
    fireEvent.click(screen.getByRole('button', { name: 'Unload qwen3:8b' }))
    await advance()
    const reads = gpuReads(backend)
    await advance(1500)
    expect(gpuReads(backend)).toBe(reads + 1)

    fireEvent.click(screen.getByRole('button', { name: 'Unload gemma3:4b' }))
    await advance()
    await showLaptop()
    const shown = gpuReads(backend)
    await advance(5000)
    expect(gpuReads(backend)).toBe(shown)
  })

  it('doesn’t look again when the unload finishes after another server is shown', async () => {
    vi.useFakeTimers()
    const backend = fakeBackend([gpu, laptop])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')], running: [runningModel('qwen3:8b')] })
    renderApp()
    await advance()
    // Ollama is slow to say what is in memory once the model is unloaded.
    const empty = { models: [], total_size: 0, total_vram: 0 }
    let answer = () => {}
    backend.on('GET', '/api/ps', (call) =>
      call.query.connection_id === gpu.id ? new Promise((resolve) => (answer = () => resolve(empty))) : empty,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Unload qwen3:8b' }))
    await advance()
    expect(backend.count('POST', '/api/unload')).toBe(1)

    await showLaptop()
    const reads = gpuReads(backend)
    answer()
    await advance(5000)
    expect(gpuReads(backend)).toBe(reads)
  })
})

describe('removing a server', () => {
  it('cancels a download to it', async () => {
    const backend = fakeBackend([gpu, laptop])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Pull model' }))
    const pullDialog = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    await user.type(within(pullDialog).getByLabelText('Model name'), 'qwen3:8b')
    await user.click(within(pullDialog).getByRole('button', { name: 'Pull' }))
    await user.click(await within(pullDialog).findByRole('button', { name: 'Hide' }))
    expect(screen.getByRole('button', { name: /Pulling qwen3:8b to GPU Server/ })).toBeInTheDocument()
    expect(backend.pulls).toHaveLength(1)
    expect(backend.pulls[0].signal?.aborted).toBe(false)

    await user.click(screen.getByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Edit GPU Server' }))
    const editor = screen.getByRole('dialog', { name: 'Edit GPU Server' })
    await user.click(within(editor).getByRole('button', { name: 'Remove' }))
    await user.click(within(editor).getByRole('button', { name: 'Remove' }))

    expect(await notification('Removed GPU Server')).toBeVisible()
    expect(backend.pulls[0].signal?.aborted).toBe(true)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Pulling qwen3:8b/ })).not.toBeInTheDocument(),
    )
    expect(screen.queryByText(/Couldn’t pull/)).not.toBeInTheDocument()
  })

  it('leaves a download to another server running', async () => {
    const backend = fakeBackend([gpu, laptop])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Pull model' }))
    const pullDialog = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    await user.type(within(pullDialog).getByLabelText('Model name'), 'qwen3:8b')
    await user.click(within(pullDialog).getByRole('button', { name: 'Pull' }))
    await user.click(await within(pullDialog).findByRole('button', { name: 'Hide' }))

    await user.click(screen.getByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Edit Laptop' }))
    const editor = screen.getByRole('dialog', { name: 'Edit Laptop' })
    await user.click(within(editor).getByRole('button', { name: 'Remove' }))
    await user.click(within(editor).getByRole('button', { name: 'Remove' }))

    expect(await notification('Removed Laptop')).toBeVisible()
    expect(backend.pulls[0].signal?.aborted).toBe(false)
    expect(screen.getByRole('button', { name: /Pulling qwen3:8b to GPU Server/ })).toBeInTheDocument()
  })
})
