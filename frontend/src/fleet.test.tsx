import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FLEET_POLL_MS } from './components/FleetView'
import en from './locales/en.json'
import es from './locales/es.json'
import { fakeBackend, reply } from './test/backend'
import { gpu, laptop, localModel, runningModel, workstation } from './test/data'
import { advance, renderApp } from './test/render'

const VIEW_KEY = 'llamabarn:view'

const switcher = () => screen.getByRole('button', { name: /change server$/ })
/** The first entry of the open server menu (the menu's button has the same words in the overview). */
const fleetButton = () => screen.getByRole('button', { name: /^All servers\s*An overview of every server$/ })
/** One server's card in the overview. */
const card = (name: string) => within(screen.getByRole('list', { name: 'Servers' })).getByRole('listitem', { name })
/** A notification, found among the notifications (screen readers get a copy elsewhere). */
const notification = async (text: string) =>
  within(await screen.findByRole('region', { name: 'Notifications' })).findByText(text)

function setVisibility(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  document.dispatchEvent(new Event('visibilitychange'))
}

/** A GPU server with two models, one of them loaded; a laptop with one; a workstation that is off. */
function threeServers() {
  const backend = fakeBackend([gpu, laptop, workstation])
  backend.server(gpu.id, {
    models: [localModel('qwen3:8b'), localModel('gemma3:4b', { family: 'gemma3', size: 3_300_000_000 })],
    running: [runningModel('qwen3:8b', { size_vram: 4_500_000_000, size_ram: 1_500_000_000, vram_percent: 75 })],
  })
  backend.server(laptop.id, { models: [localModel('llama3.2:3b', { family: 'llama', size: 2_000_000_000 })] })
  backend.server(workstation.id, { online: false, models: [localModel('qwen3:32b')] })
  return backend
}

/** The app, switched to the overview from the server menu. */
async function openFleet() {
  const view = renderApp()
  await view.user.click(await screen.findByRole('button', { name: /change server$/ }))
  await view.user.click(fleetButton())
  await screen.findByRole('heading', { level: 2, name: 'All servers' })
  return view
}

/** How many times the app asked one server what it has in memory. */
const reads = (backend: ReturnType<typeof fakeBackend>, id: string) =>
  backend.calls.filter((call) => call.path === '/api/ps' && call.query.connection_id === id).length

describe('the overview of every server', () => {
  it('is in the server menu, with a single server too, and is remembered', async () => {
    fakeBackend([gpu])
    const { user, unmount } = renderApp()
    await screen.findByText('Ollama 0.13.2 on GPU Server')
    await user.click(switcher())
    expect(fleetButton()).toHaveTextContent(en['switcher.fleet_hint'])
    expect(fleetButton()).not.toHaveAttribute('aria-current')
    await user.click(fleetButton())

    expect(await screen.findByRole('heading', { level: 2, name: 'All servers' })).toBeInTheDocument()
    expect(switcher()).toHaveAccessibleName(/^All servers/)
    expect(document.title).toBe('All servers – LlamaBarn')
    expect(screen.getByText('1 of 1 server online')).toBeInTheDocument()
    expect(card('GPU Server')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    // The footer names one server's Ollama only on that server's page.
    expect(screen.queryByText('Ollama 0.13.2 on GPU Server')).not.toBeInTheDocument()
    expect(localStorage.getItem(VIEW_KEY)).toBe('fleet')

    await user.click(switcher())
    expect(fleetButton()).toHaveAttribute('aria-current', 'true')
    const list = screen.getByRole('list', { name: 'Ollama servers' })
    expect(within(list).getByRole('button', { name: /^GPU Server/ })).not.toHaveAttribute('aria-current')

    // The next visit opens on the overview.
    unmount()
    renderApp()
    expect(await screen.findByRole('heading', { level: 2, name: 'All servers' })).toBeInTheDocument()
  })

  it('shows what each server has in memory and on disk, and why one doesn’t answer', async () => {
    const backend = threeServers()
    await openFleet()
    await waitFor(() => expect(screen.getByText('2 of 3 servers online')).toBeInTheDocument())
    expect(screen.getByText(en['fleet.intro'])).toBeInTheDocument()

    const gpuCard = card('GPU Server')
    expect(within(gpuCard).getByText('192.168.1.50:11434')).toBeInTheDocument()
    expect(within(gpuCard).getByText('Online')).toBeInTheDocument()
    expect(within(gpuCard).getByText('Ollama 0.13.2')).toBeInTheDocument()
    expect(await within(gpuCard).findByText('qwen3:8b')).toBeInTheDocument()
    expect(within(gpuCard).getByRole('img', { name: '4.2 GB on the GPU, 1.4 GB in system RAM' })).toBeInTheDocument()
    expect(within(gpuCard).getByText('GPU 75%')).toBeInTheDocument()
    expect(within(gpuCard).getByRole('button', { name: 'Unload qwen3:8b from GPU Server' })).toBeEnabled()
    expect(within(gpuCard).getByText('2 models')).toBeInTheDocument()
    expect(within(gpuCard).getByText('7.9 GB on disk')).toBeInTheDocument()
    // Only what is loaded is listed by name.
    expect(within(gpuCard).queryByText('gemma3:4b')).not.toBeInTheDocument()
    // With no VRAM or RAM set for it, nothing to compare the memory in use with.
    expect(within(gpuCard).queryByText('GPU', { selector: 'dt' })).not.toBeInTheDocument()

    const laptopCard = card('Laptop')
    expect(await within(laptopCard).findByText('No model is loaded.')).toBeInTheDocument()
    expect(within(laptopCard).getByText('1 model')).toBeInTheDocument()
    expect(within(laptopCard).getByText('1.9 GB on disk')).toBeInTheDocument()

    const off = card('Workstation')
    expect(within(off).getByText('Offline')).toBeInTheDocument()
    expect(within(off).getByText('Connection refused by 192.168.1.70:11434.')).toBeInTheDocument()
    expect(within(off).getByRole('button', { name: 'Wake Server: Workstation' })).toBeInTheDocument()
    expect(within(off).getByRole('button', { name: 'Retry: Workstation' })).toBeInTheDocument()
    expect(within(off).queryByText(/on disk/)).not.toBeInTheDocument()

    // Each server that answers is asked for both lists; the one that is off isn't asked.
    for (const id of [gpu.id, laptop.id]) {
      expect(backend.calls).toContainEqual(expect.objectContaining({ path: '/api/ps', query: { connection_id: id } }))
      expect(backend.calls).toContainEqual(expect.objectContaining({ path: '/api/models', query: { connection_id: id } }))
    }
    expect(backend.calls).not.toContainEqual(expect.objectContaining({ query: { connection_id: workstation.id } }))
  })

  it('compares the memory in use with what each server has, where it is set', async () => {
    const backend = fakeBackend([{ ...gpu, vram_gb: 4, ram_gb: 32 }, { ...laptop, ram_gb: 16 }, workstation])
    backend.server(gpu.id, {
      models: [localModel('qwen3:8b')],
      running: [runningModel('qwen3:8b', { size_vram: 4_500_000_000, size_ram: 1_500_000_000, vram_percent: 75 })],
    })
    backend.server(laptop.id, {
      models: [localModel('llama3.2:3b', { size: 2_000_000_000 })],
      running: [runningModel('llama3.2:3b', { size: 2_000_000_000, size_vram: 2_000_000_000 })],
    })
    backend.server(workstation.id, { online: false })
    await openFleet()

    // 4.5 and 1.5 billion bytes: 4.2 and 1.4 GB, of 1024³ bytes like the memory set.
    const gpuCard = card('GPU Server')
    const gpuUse = await within(gpuCard).findByText('4.2 / 4 GB')
    expect(gpuUse.parentElement).toHaveClass('text-alarm')
    expect(gpuUse.parentElement).toHaveTextContent('4.2 GB, more than the 4 GB set for this server')
    expect(within(gpuCard).getByText('1.4 / 32 GB').parentElement).toHaveTextContent('1.4 GB of 32 GB')

    // Only the RAM is set for the laptop.
    const laptopCard = card('Laptop')
    expect(await within(laptopCard).findByText('0.0 / 16 GB')).toBeInTheDocument()
    expect(within(laptopCard).queryByText('GPU', { selector: 'dt' })).not.toBeInTheDocument()
  })

  it('never shows less than nothing in RAM, though Ollama counts more in VRAM than in all', async () => {
    const backend = fakeBackend([{ ...gpu, ram_gb: 16 }])
    backend.server(gpu.id, {
      models: [localModel('qwen3:8b')],
      running: [runningModel('qwen3:8b', { size: 5_000_000_000, size_vram: 5_100_000_000, size_ram: 0 })],
    })
    await openFleet()
    const ram = await within(card('GPU Server')).findByText('0.0 / 16 GB')
    expect(ram.parentElement).toHaveTextContent('0 B of 16 GB')
    expect(ram.parentElement).not.toHaveClass('text-alarm')
  })

  it('keeps what a card shows when a later read of its server fails', async () => {
    vi.useFakeTimers()
    const backend = threeServers()
    let failing = true
    // /api/ps as the fake answers it, but for GPU Server while `failing`.
    backend.on('GET', '/api/ps', (call) => {
      const id = call.query.connection_id ?? ''
      if (failing && id === gpu.id) return reply(504, { detail: 'Ollama on GPU Server did not answer in time.' })
      const { running } = backend.server(id)
      return {
        models: running,
        total_size: running.reduce((sum, model) => sum + model.size, 0),
        total_vram: running.reduce((sum, model) => sum + model.size_vram, 0),
      }
    })
    localStorage.setItem(VIEW_KEY, 'fleet')
    renderApp()
    await advance()
    // Nothing read yet: the card says why.
    expect(
      within(card('GPU Server')).getByText('Couldn’t read GPU Server: Ollama on GPU Server did not answer in time.'),
    ).toBeInTheDocument()

    failing = false
    await advance(FLEET_POLL_MS)
    expect(within(card('GPU Server')).getByText('qwen3:8b')).toBeInTheDocument()
    expect(within(card('GPU Server')).getByText('2 models')).toBeInTheDocument()

    failing = true
    await advance(FLEET_POLL_MS)
    expect(reads(backend, gpu.id)).toBe(3)
    expect(within(card('GPU Server')).getByText('qwen3:8b')).toBeInTheDocument()
    expect(within(card('GPU Server')).getByText('2 models')).toBeInTheDocument()
    expect(within(card('GPU Server')).queryByText(/^Couldn’t read/)).not.toBeInTheDocument()
  })

  it('unloads a model from a card', async () => {
    const backend = threeServers()
    const { user } = await openFleet()
    await user.click(await within(card('GPU Server')).findByRole('button', { name: 'Unload qwen3:8b from GPU Server' }))

    expect(await notification('Unloaded qwen3:8b from GPU Server')).toBeVisible()
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: '/api/unload',
      query: { connection_id: 'gpu' },
      body: { model: 'qwen3:8b' },
    })
    await waitFor(() => expect(within(card('GPU Server')).getByText('No model is loaded.')).toBeInTheDocument())
    expect(within(card('GPU Server')).getByText('2 models')).toBeInTheDocument()
  })

  it('opens the page of one server', async () => {
    threeServers()
    const { user } = await openFleet()
    await user.click(within(card('Laptop')).getByRole('button', { name: 'Open Laptop' }))

    expect(await within(screen.getByRole('table')).findByText('llama3.2:3b')).toBeInTheDocument()
    expect(switcher()).toHaveAccessibleName(/^Laptop/)
    expect(document.title).toBe('Laptop – LlamaBarn')
    expect(screen.getByRole('main')).toHaveFocus()
    expect(screen.queryByRole('heading', { level: 2, name: 'All servers' })).not.toBeInTheDocument()
    expect(localStorage.getItem(VIEW_KEY)).toBe('server')
    expect(localStorage.getItem('llamabarn:connection')).toBe(laptop.id)
  })

  it('checks a server that is off again', async () => {
    const backend = threeServers()
    const { user } = await openFleet()
    const retry = await within(card('Workstation')).findByRole('button', { name: 'Retry: Workstation' })
    await user.click(retry)
    await waitFor(() => expect(within(card('Workstation')).getByRole('status')).toHaveTextContent('Workstation is still offline.'))
    expect(backend.count('GET', `/api/connections/${workstation.id}/status`)).toBe(1)

    backend.server(workstation.id, { online: true })
    await user.click(retry)
    const woken = card('Workstation')
    await waitFor(() => expect(within(woken).getByText('Online')).toBeInTheDocument())
    expect(await within(woken).findByText('1 model')).toBeInTheDocument()
    expect(within(woken).queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument()
    expect(screen.getByText('3 of 3 servers online')).toBeInTheDocument()
  })

  it('wakes a server that has a MAC address, and only those', async () => {
    const backend = threeServers()
    backend.server(laptop.id, { online: false })
    const { user } = await openFleet()
    const off = card('Workstation')
    await user.click(await within(off).findByRole('button', { name: 'Wake Server: Workstation' }))

    expect(backend.count('POST', `/api/connections/${workstation.id}/wake`)).toBe(1)
    expect(await within(off).findByText('Waking up Workstation…')).toBeInTheDocument()
    expect(within(off).getByText('Waking…')).toBeInTheDocument()
    await user.click(within(off).getByRole('button', { name: 'Stop waiting: Workstation' }))
    expect(within(off).getByRole('button', { name: 'Wake Server: Workstation' })).toBeInTheDocument()

    expect(within(card('Laptop')).getByRole('button', { name: 'Retry: Laptop' })).toBeInTheDocument()
    expect(within(card('Laptop')).queryByRole('button', { name: /^Wake Server/ })).not.toBeInTheDocument()
  })

  it('reads the servers again every 10 seconds, while the tab is visible, and on Refresh', async () => {
    vi.useFakeTimers()
    const backend = threeServers()
    localStorage.setItem(VIEW_KEY, 'fleet')
    renderApp()
    await advance()
    expect(within(card('GPU Server')).getByText('2 models')).toBeInTheDocument()
    expect(reads(backend, gpu.id)).toBe(1)
    expect(reads(backend, laptop.id)).toBe(1)

    backend.server(laptop.id, { running: [runningModel('llama3.2:3b')] })
    await advance(FLEET_POLL_MS)
    expect(reads(backend, gpu.id)).toBe(2)
    expect(within(card('Laptop')).getByText('llama3.2:3b')).toBeInTheDocument()

    setVisibility('hidden')
    await advance(FLEET_POLL_MS * 3)
    expect(reads(backend, gpu.id)).toBe(2)
    setVisibility('visible')
    await advance()
    expect(reads(backend, gpu.id)).toBe(3)

    screen.getByRole('button', { name: 'Refresh' }).click()
    await advance()
    expect(reads(backend, gpu.id)).toBe(4)
    expect(reads(backend, workstation.id)).toBe(0)
  })

  it('stops reading a server after an unload once another view is shown', async () => {
    vi.useFakeTimers()
    const backend = threeServers()
    localStorage.setItem(VIEW_KEY, 'fleet')
    renderApp()
    await advance()
    fireEvent.click(within(card('GPU Server')).getByRole('button', { name: 'Unload qwen3:8b from GPU Server' }))
    await advance()
    expect(backend.count('POST', '/api/unload')).toBe(1)

    fireEvent.click(within(card('Laptop')).getByRole('button', { name: 'Open Laptop' }))
    await advance()
    expect(switcher()).toHaveAccessibleName(/^Laptop/)
    const before = reads(backend, gpu.id)
    await advance(FLEET_POLL_MS)
    expect(reads(backend, gpu.id)).toBe(before)
  })

  it('leaves the explanation out in expert mode', async () => {
    threeServers()
    localStorage.setItem(VIEW_KEY, 'fleet')
    renderApp({ expert: true })
    expect(await screen.findByRole('heading', { level: 2, name: 'All servers' })).toBeInTheDocument()
    expect(await within(card('GPU Server')).findByText('2 models')).toBeInTheDocument()
    expect(screen.queryByText(en['fleet.intro'])).not.toBeInTheDocument()
  })

  it('in Spanish', async () => {
    threeServers()
    localStorage.setItem(VIEW_KEY, 'fleet')
    renderApp({ locale: 'es' })
    expect(await screen.findByRole('heading', { level: 2, name: 'Todos los servidores' })).toBeInTheDocument()
    expect(document.title).toBe('Todos los servidores – LlamaBarn')
    expect(screen.getByText(es['fleet.intro'])).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('2 de 3 servidores en línea')).toBeInTheDocument())
    const gpuCard = within(screen.getByRole('list', { name: 'Servidores' })).getByRole('listitem', { name: 'GPU Server' })
    expect(await within(gpuCard).findByText('2 modelos')).toBeInTheDocument()
    expect(within(gpuCard).getByText('7,9 GB en disco')).toBeInTheDocument()
    expect(within(gpuCard).getByRole('button', { name: 'Liberar qwen3:8b de GPU Server' })).toBeInTheDocument()
    expect(within(gpuCard).getByRole('button', { name: 'Abrir GPU Server' })).toBeInTheDocument()
  })
})
