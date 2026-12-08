import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { fakeBackend, reply } from './test/backend'
import { gpu, localModel, runningModel } from './test/data'
import { renderApp } from './test/render'

/** A notification, found among the notifications (screen readers get a copy elsewhere). */
const notification = async (text: string, region = 'Notifications') =>
  within(await screen.findByRole('region', { name: region })).findByText(text)

function withLoaded() {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, {
    models: [localModel('qwen3:8b'), localModel('llama3.3:70b')],
    running: [
      runningModel('qwen3:8b'),
      runningModel('llama3.3:70b', { keep_alive_forever: true, expires_in: null, size: 40e9, size_vram: 30e9 }),
    ],
  })
  return backend
}

describe('pinning a model in VRAM', () => {
  it('keeps a loaded model in memory until it is unloaded', async () => {
    const backend = withLoaded()
    const { user } = renderApp()
    const memory = await screen.findByRole('region', { name: 'In memory' })
    await user.click(await within(memory).findByRole('button', { name: 'Pin qwen3:8b in VRAM' }))

    expect(await notification('Pinned qwen3:8b in VRAM: it stays loaded until you unload it')).toBeVisible()
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: '/api/load',
      query: { connection_id: 'gpu' },
      body: { model: 'qwen3:8b', keep_alive: -1 },
    })
    // What is in memory is asked again: the model shows as pinned.
    await waitFor(() => expect(within(memory).queryByRole('button', { name: 'Pin qwen3:8b in VRAM' })).toBeNull())
    expect(within(memory).getAllByText('Pinned in VRAM')).toHaveLength(2)
    expect(within(memory).getAllByText('Stays loaded until you unload it')).toHaveLength(2)
    expect(within(memory).getByRole('button', { name: 'Unload qwen3:8b' })).toBeEnabled()
    // Its button is gone: focus goes to the list.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'In memory' })).toHaveFocus())
  })

  it('shows a model pinned already, with no button to pin it', async () => {
    withLoaded()
    renderApp()
    const memory = await screen.findByRole('region', { name: 'In memory' })
    const pinned = (await within(memory).findByRole('heading', { name: 'llama3.3:70b' })).closest('li')!
    expect(within(pinned).getByText('Pinned in VRAM')).toBeInTheDocument()
    expect(within(pinned).queryByRole('button', { name: /^Pin/ })).not.toBeInTheDocument()
    expect(within(pinned).getByRole('button', { name: 'Unload llama3.3:70b' })).toBeEnabled()
    const loaded = within(memory).getByRole('heading', { name: 'qwen3:8b' }).closest('li')!
    expect(within(loaded).queryByText('Pinned in VRAM')).not.toBeInTheDocument()
    expect(within(loaded).getByRole('button', { name: 'Pin qwen3:8b in VRAM' })).toBeEnabled()
  })

  it('says it is pinning, keeping the focus, until Ollama is done', async () => {
    const backend = withLoaded()
    let finish = () => {}
    backend.on('POST', '/api/load', () => new Promise((resolve) => (finish = () => resolve({ status: 'loaded' }))))
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Pin qwen3:8b in VRAM' }))

    const busy = await screen.findByRole('button', { name: 'Pinning qwen3:8b…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(busy).toHaveFocus()
    await user.click(busy)
    expect(backend.count('POST', '/api/load')).toBe(1)

    finish()
    expect(await notification('Pinned qwen3:8b in VRAM: it stays loaded until you unload it')).toBeVisible()
  })

  it('says why it couldn’t', async () => {
    const backend = withLoaded()
    backend.on('POST', '/api/load', () => reply(500, { detail: 'model requires more system memory than is available' }))
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Pin qwen3:8b in VRAM' }))
    expect(
      await notification('Couldn’t pin qwen3:8b in VRAM: model requires more system memory than is available'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Pin qwen3:8b in VRAM' })).not.toHaveAttribute('aria-disabled')
  })

  it('stays available in expert mode', async () => {
    withLoaded()
    renderApp({ expert: true })
    expect(await screen.findByRole('button', { name: 'Pin qwen3:8b in VRAM' })).toBeEnabled()
    expect(screen.getByText('Pinned in VRAM')).toBeInTheDocument()
  })

  it('in Spanish', async () => {
    const backend = withLoaded()
    const { user } = renderApp({ locale: 'es' })
    const memory = await screen.findByRole('region', { name: 'En memoria' })
    expect(await within(memory).findByText('Fijado en VRAM')).toBeInTheDocument()
    await user.click(await within(memory).findByRole('button', { name: 'Fijar qwen3:8b en VRAM' }))
    expect(
      await notification('qwen3:8b fijado en VRAM: sigue cargado hasta que lo liberes', 'Notificaciones'),
    ).toBeVisible()
    expect(backend.calls).toContainEqual(expect.objectContaining({ path: '/api/load', body: { model: 'qwen3:8b', keep_alive: -1 } }))
    await waitFor(() => expect(within(memory).getAllByText('Fijado en VRAM')).toHaveLength(2))
  })
})
