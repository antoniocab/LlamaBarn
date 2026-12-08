import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBackend, reply, type FakeBackend } from './test/backend'
import { gpu, localModel, workstation } from './test/data'
import { advance, renderApp } from './test/render'

const STATUS = `/api/connections/${workstation.id}/status`

/** The app on a workstation that is switched off; the clock is fake. */
async function asleep(): Promise<FakeBackend> {
  const backend = fakeBackend([workstation])
  backend.server(workstation.id, { online: false, models: [localModel('qwen3:32b')] })
  renderApp()
  await advance()
  expect(screen.getByRole('heading', { name: 'Workstation is offline' })).toBeInTheDocument()
  return backend
}

const wakeButton = () => screen.getByRole('button', { name: 'Wake Server' })

describe('Wake-on-LAN', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('sends the packet, checks every 3 seconds and shows the server once it answers', async () => {
    const backend = await asleep()
    fireEvent.click(wakeButton())
    await advance()
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: `/api/connections/${workstation.id}/wake`,
      query: {},
      body: {},
    })
    expect(screen.getByRole('heading', { name: 'Waking up Workstation…' })).toBeInTheDocument()
    expect(screen.getByText(/^Sent a Wake-on-LAN packet to/)).toHaveTextContent('AA:BB:CC:DD:EE:FF')
    expect(screen.getByRole('button', { name: /change server$/ })).toHaveTextContent('Waking…')

    await advance(3000)
    await advance(3000)
    expect(backend.count('GET', STATUS)).toBe(2)
    expect(screen.getByText('6 s of 60 s')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Time waited' })).toHaveAttribute('value', '6')

    backend.server(workstation.id, { online: true })
    await advance(3000)
    expect(backend.count('GET', STATUS)).toBe(3)
    expect(within(screen.getByRole('region', { name: 'Notifications' })).getByText('Workstation is online')).toBeVisible()
    expect(within(screen.getByRole('table')).getByText('qwen3:32b')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /change server$/ })).toHaveTextContent('Online')

    // Once it answered, the checks stop.
    await advance(15_000)
    expect(backend.count('GET', STATUS)).toBe(3)
  })

  it('gives up after 60 seconds and offers to try again', async () => {
    const backend = await asleep()
    fireEvent.click(wakeButton())
    await advance()
    await advance(59_000)
    expect(screen.getByRole('heading', { name: 'Waking up Workstation…' })).toBeInTheDocument()

    await advance(1000)
    expect(screen.getByRole('heading', { name: 'Workstation didn’t wake up' })).toBeInTheDocument()
    expect(screen.getByText(/No answer from/)).toHaveTextContent('No answer from 192.168.1.70:11434 within 60 seconds.')
    expect(within(screen.getByRole('main')).getByText(/network_mode: host/)).toBeInTheDocument()
    expect(backend.count('GET', STATUS)).toBe(20)
    expect(screen.getByRole('button', { name: /change server$/ })).toHaveTextContent('Offline')

    await advance(30_000)
    expect(backend.count('GET', STATUS)).toBe(20)

    fireEvent.click(screen.getByRole('button', { name: 'Wake again' }))
    await advance()
    expect(backend.count('POST', `/api/connections/${workstation.id}/wake`)).toBe(2)
    expect(screen.getByRole('heading', { name: 'Waking up Workstation…' })).toBeInTheDocument()
  })

  it('stops checking when asked', async () => {
    const backend = await asleep()
    fireEvent.click(wakeButton())
    await advance()
    await advance(3000)
    fireEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
    await advance()
    expect(screen.getByRole('heading', { name: 'Workstation is offline' })).toBeInTheDocument()
    expect(wakeButton()).toBeEnabled()

    await advance(30_000)
    expect(backend.count('GET', STATUS)).toBe(1)
  })

  it('says so when the packet can’t be sent', async () => {
    const backend = await asleep()
    backend.on('POST', '/api/connections/:id/wake', () =>
      reply(500, { detail: 'Couldn’t send the Wake-on-LAN packet to 192.168.1.255: Permission denied' }),
    )
    fireEvent.click(wakeButton())
    await advance()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Couldn’t send the Wake-on-LAN packet: Couldn’t send the Wake-on-LAN packet to 192.168.1.255: Permission denied',
    )
    expect(
      within(screen.getByRole('region', { name: 'Notifications' })).getByText(/^Couldn’t wake Workstation:/),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Wake again' })).toBeEnabled()

    await advance(10_000)
    expect(backend.count('GET', STATUS)).toBe(0)
  })

  it('wakes a server from the server menu, staying on the current one', async () => {
    const backend = fakeBackend([gpu, workstation])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    backend.server(workstation.id, { online: false })
    renderApp()
    await advance()
    fireEvent.click(screen.getByRole('button', { name: /change server$/ }))
    const list = screen.getByRole('list', { name: 'Ollama servers' })
    fireEvent.click(within(list).getByRole('button', { name: /^Wake Server/ }))
    await advance()

    expect(backend.count('POST', `/api/connections/${workstation.id}/wake`)).toBe(1)
    const row = within(list).getByRole('button', { name: /^Workstation/ })
    expect(row).toHaveTextContent('Waking…')
    // The button went away; focus stays on the server's row.
    expect(row).toHaveFocus()
    expect(within(screen.getByRole('table')).getByText('qwen3:8b')).toBeInTheDocument()

    backend.server(workstation.id, { online: true })
    await advance(3000)
    expect(row).toHaveTextContent('Online')
    expect(within(screen.getByRole('region', { name: 'Notifications' })).getByText('Workstation is online')).toBeVisible()
  })
})
