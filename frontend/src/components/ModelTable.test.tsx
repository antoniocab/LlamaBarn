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

describe('Pull model', () => {
  it('waits for the server to answer', () => {
    renderTable({ models: null, canPull: false })
    expect(screen.getByRole('button', { name: 'Pull model' })).toBeDisabled()
  })
})
