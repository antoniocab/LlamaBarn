import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { RunningModels } from '../lib/api'
import { I18nProvider } from '../lib/i18n'
import { GB } from '../lib/memory'
import { fakeBackend } from '../test/backend'
import { connection, localModel, runningModel } from '../test/data'
import { renderApp } from '../test/render'
import { ActiveMemoryBar } from './ActiveMemoryBar'

/** Whole bytes in `value` GB, as LlamaBarn counts them: 1 GB = 1024³ bytes. */
const gb = (value: number) => Math.round(value * GB)

/** 21.9 GB on the GPU and 1.9 GB in system RAM: a model split between both, and one all on the GPU. */
const RUNNING: RunningModels = {
  models: [
    runningModel('qwen3:32b', { size: gb(23.2), size_vram: gb(21.3), size_ram: gb(1.9), vram_percent: 92 }),
    runningModel('nomic-embed-text:latest', { size: gb(0.6), size_vram: gb(0.6) }),
  ],
  total_size: gb(23.8),
  total_vram: gb(21.9),
}

interface Options {
  data?: RunningModels
  vramGb?: number | null
  ramGb?: number | null
  locale?: 'en' | 'es'
}

function renderBar({ data = RUNNING, vramGb = null, ramGb = null, locale = 'en' }: Options = {}) {
  render(
    <I18nProvider locale={locale}>
      <ActiveMemoryBar
        running={{ data, receivedAt: Date.now() }}
        vramGb={vramGb}
        ramGb={ramGb}
        unloading={new Set()}
        onUnload={vi.fn()}
      />
    </I18nProvider>,
  )
}

/** The value of one of the totals next to the heading, by its label. */
const total = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement

describe('the memory in use', () => {
  it('is shown alone while the server’s memory isn’t set', () => {
    renderBar()
    expect(total('GPU')).toHaveTextContent(/^21\.9 GB$/)
    expect(total('RAM')).toHaveTextContent(/^1\.9 GB$/)
    expect(total('Total')).toHaveTextContent(/^23\.8 GB$/)
  })

  it('is shown against the VRAM and RAM set for the server', () => {
    renderBar({ vramGb: 32, ramGb: 64 })
    expect(within(total('GPU')).getByText('21.9 / 32 GB')).toBeInTheDocument()
    expect(within(total('RAM')).getByText('1.9 / 64 GB')).toBeInTheDocument()
    // Screen readers hear it in words, and the plain amount stays the visible text's twin.
    expect(within(total('GPU')).getByText('21.9 GB of 32 GB')).toHaveClass('sr-only')
    expect(within(total('GPU')).getByText('21.9 / 32 GB')).toHaveAttribute('aria-hidden', 'true')
    expect(total('GPU').querySelector('svg')).toBeNull()
    expect(total('Total')).toHaveTextContent(/^23\.8 GB$/)
  })

  it('is marked when it nearly fills what the server has, and when it goes past it', () => {
    renderBar({ vramGb: 24, ramGb: 1.5 })
    const gpu = within(total('GPU')).getByText('21.9 / 24 GB').parentElement!
    expect(gpu).toHaveClass('text-[#ffb07a]')
    expect(gpu.querySelector('svg')).not.toBeNull()
    expect(gpu).toHaveTextContent('21.9 GB of 24 GB, nearly full')

    const ram = within(total('RAM')).getByText('1.9 / 1.5 GB').parentElement!
    expect(ram).toHaveClass('text-alarm')
    expect(ram.querySelector('svg')).not.toBeNull()
    expect(ram).toHaveTextContent('1.9 GB, more than the 1.5 GB set for this server')
  })

  it('counts in binary GB, like the card’s own: 95 % of a 24 GB GPU is nearly full, not past it', () => {
    // 24.5 GB to the Ollama CLI, which counts 10⁹ bytes to the GB.
    const used = gb(0.95 * 24)
    const model = runningModel('qwen3:32b', { size: used, size_vram: used, size_ram: 0, vram_percent: 100 })
    renderBar({ data: { models: [model], total_size: used, total_vram: used }, vramGb: 24 })
    const gpu = within(total('GPU')).getByText('22.8 / 24 GB').parentElement!
    expect(gpu).toHaveClass('text-[#ffb07a]')
    expect(gpu).not.toHaveClass('text-alarm')
    expect(gpu).toHaveTextContent('22.8 GB of 24 GB, nearly full')
  })

  it('is past the server’s memory only when the GB shown are: 8.0 / 8 GB is nearly full', () => {
    const used = gb(8.04)
    const model = runningModel('llama3.1:8b', { size: used, size_vram: used, size_ram: 0, vram_percent: 100 })
    renderBar({ data: { models: [model], total_size: used, total_vram: used }, vramGb: 8 })
    const gpu = within(total('GPU')).getByText('8.0 / 8 GB').parentElement!
    expect(gpu).toHaveClass('text-[#ffb07a]')
    expect(gpu).not.toHaveClass('text-alarm')
    expect(gpu).toHaveTextContent('8.0 GB of 8 GB, nearly full')
  })

  it('never shows less than nothing in RAM, though Ollama counts more in VRAM than in all', () => {
    const model = runningModel('qwen3:8b', { size: gb(5.2), size_vram: gb(5.3), size_ram: 0, vram_percent: 100 })
    const data = { models: [model], total_size: gb(5.2), total_vram: gb(5.3) }
    renderBar({ data })
    expect(total('RAM')).toHaveTextContent(/^0 B$/)
    cleanup()
    renderBar({ data, ramGb: 64 })
    expect(within(total('RAM')).getByText('0.0 / 64 GB')).toBeInTheDocument()
  })

  it('is compared only with what is set', () => {
    renderBar({ ramGb: 64 })
    expect(total('GPU')).toHaveTextContent(/^21\.9 GB$/)
    expect(within(total('RAM')).getByText('1.9 / 64 GB')).toBeInTheDocument()
  })

  it('in Spanish', () => {
    renderBar({ vramGb: 24, ramGb: 7.5, locale: 'es' })
    expect(within(total('GPU')).getByText('21,9 / 24 GB')).toBeInTheDocument()
    expect(total('GPU')).toHaveTextContent('21,9 GB de 24 GB, casi al límite')
    expect(within(total('RAM')).getByText('1,9 / 7,5 GB')).toBeInTheDocument()
    expect(total('RAM')).toHaveTextContent('1,9 GB de 7,5 GB')
  })

  it('is compared with the memory set for the server shown', async () => {
    const gpu = connection({ vram_gb: 24, ram_gb: 64 })
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, {
      models: [localModel('qwen3:8b')],
      running: [runningModel('qwen3:8b', { size: 6_000_000_000, size_vram: 4_500_000_000, size_ram: 1_500_000_000 })],
    })
    renderApp()
    const memory = await screen.findByRole('region', { name: 'In memory' })
    // 4.5 and 1.5 billion bytes: 4.2 and 1.4 GB.
    await waitFor(() => expect(within(memory).getByText('4.2 / 24 GB')).toBeInTheDocument())
    expect(within(memory).getByText('1.4 / 64 GB')).toBeInTheDocument()
  })
})
