import { render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { localModel } from '../test/data'
import { ModelTable } from './ModelTable'

const HF_MODEL = 'hf.co/unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M'

function renderTable(props: Partial<ComponentProps<typeof ModelTable>> = {}) {
  render(
    <ModelTable
      models={[localModel('qwen3:8b'), localModel(HF_MODEL)]}
      totalSize={10_400_000_000}
      error={null}
      loaded={new Set()}
      highlight={null}
      chatUrl={null}
      canPull
      onConfigure={vi.fn()}
      onDelete={vi.fn()}
      onPull={vi.fn()}
      onRetry={vi.fn()}
      {...props}
    />,
  )
}

describe('Open in Chat', () => {
  it('links every model to the chat app, in a new tab, with its name encoded', () => {
    renderTable({ chatUrl: 'http://192.168.1.50:3000/?models={model}' })
    expect(screen.getAllByRole('link', { name: /^Open in Chat/ })).toHaveLength(2)
    const link = screen.getByRole('link', { name: `Open in Chat: ${HF_MODEL} (new tab)` })
    expect(link).toHaveAttribute(
      'href',
      'http://192.168.1.50:3000/?models=hf.co%2Funsloth%2FQwen3-Coder-30B-A3B-Instruct-GGUF%3AQ4_K_M',
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('is left out without a chat URL', () => {
    renderTable({ chatUrl: null })
    expect(screen.queryByRole('link', { name: /Open in Chat/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Configure qwen3:8b' })).toBeInTheDocument()
  })

  it('is left out when the chat URL would not make a web link', () => {
    renderTable({ chatUrl: 'javascript:alert(1)//{model}' })
    expect(screen.queryByRole('link', { name: /Open in Chat/ })).not.toBeInTheDocument()
  })
})

describe('the actions of a row', () => {
  it('are icons that show their names on hover, except Configure, which writes it', () => {
    renderTable({
      chatUrl: 'http://192.168.1.50:3000/?models={model}',
      onLoad: vi.fn(),
      onDuplicate: vi.fn(),
      onBenchmark: vi.fn(),
    })
    const icons = [
      screen.getByRole('button', { name: 'Load qwen3:8b' }),
      screen.getByRole('link', { name: 'Open in Chat: qwen3:8b (new tab)' }),
      screen.getByRole('button', { name: 'Duplicate qwen3:8b' }),
      screen.getByRole('button', { name: 'Benchmark qwen3:8b' }),
      screen.getByRole('button', { name: 'Delete qwen3:8b' }),
    ]
    for (const action of icons) {
      // The tooltip says what a screen reader says.
      expect(action).toHaveTextContent(/^$/)
      expect(action).toHaveAttribute('title', action.getAttribute('aria-label'))
    }
    const configure = screen.getByRole('button', { name: 'Configure qwen3:8b' })
    expect(configure).toHaveTextContent('Configure')
    expect(configure).not.toHaveAttribute('title')
  })

  it('keep the tooltip in step while a model loads or is measured', () => {
    renderTable({
      onLoad: vi.fn(),
      loading: new Set(['qwen3:8b']),
      onBenchmark: vi.fn(),
      benchmarking: 'qwen3:8b',
    })
    expect(screen.getByRole('button', { name: 'Loading qwen3:8b…' })).toHaveAttribute('title', 'Loading qwen3:8b…')
    expect(screen.getByRole('button', { name: 'Measuring qwen3:8b…' })).toHaveAttribute('title', 'Measuring qwen3:8b…')
  })
})

describe('Pull model', () => {
  it('waits for the server to answer', () => {
    renderTable({ models: null, canPull: false })
    expect(screen.getByRole('button', { name: 'Pull model' })).toBeDisabled()
  })
})

describe('the In memory badge', () => {
  /** The row of one model, by its name as listed. */
  const row = (name: string) => screen.getByText(name, { selector: 'th span' }).closest('tr')!

  it('matches the names Ollama lists as loaded the way Ollama compares them', () => {
    renderTable({
      models: [localModel('qwen3:8b'), localModel('llama3:latest'), localModel('gemma3:4b')],
      // As `ollama ps` may list them: another case, and no tag for :latest.
      loaded: new Set(['Qwen3:8B', 'llama3']),
      onLoad: vi.fn(),
    })
    expect(row('qwen3:8b')).toHaveTextContent('In memory')
    expect(row('llama3:latest')).toHaveTextContent('In memory')
    expect(row('gemma3:4b')).not.toHaveTextContent('In memory')
    // A model already in memory can't be loaded again.
    expect(screen.queryByRole('button', { name: 'Load qwen3:8b' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Load gemma3:4b' })).toBeInTheDocument()
  })
})
