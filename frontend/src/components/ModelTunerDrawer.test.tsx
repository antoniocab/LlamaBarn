import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { CONTEXT_HELP, GPU_HELP, SLIDERS } from '../lib/presets'
import { fakeBackend } from '../test/backend'
import { gpu, localModel, modelDetails } from '../test/data'
import { ModelTunerDrawer } from './ModelTunerDrawer'

async function openTuner() {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, { details: { 'qwen3:8b': modelDetails('qwen3:8b', { context_length: 40960 }) } })
  const onSaved = vi.fn()
  const user = userEvent.setup()
  render(
    <ModelTunerDrawer
      connection={gpu}
      target={{ model: localModel('qwen3:8b'), session: 1 }}
      open
      existing={[localModel('qwen3:8b')]}
      onClose={vi.fn()}
      onSaved={onSaved}
    />,
  )
  const dialog = screen.getByRole('dialog')
  await within(dialog).findByLabelText('Context length')
  return { backend, dialog, onSaved, user }
}

describe('parameter help', () => {
  it('explains each setting', async () => {
    await openTuner()
    expect(SLIDERS.length).toBeGreaterThan(0)
    for (const spec of SLIDERS) {
      expect(screen.getByRole('slider', { name: spec.label })).toHaveAccessibleDescription(spec.help.text)
    }
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(
      expect.stringContaining(CONTEXT_HELP.text),
    )
    expect(screen.getByLabelText('GPU layers')).toHaveAccessibleDescription(expect.stringContaining(GPU_HELP.text))
  })

  it('warns that a longer context and more GPU layers take VRAM', async () => {
    await openTuner()
    expect(CONTEXT_HELP.vram).toMatch(/VRAM/)
    expect(GPU_HELP.vram).toMatch(/VRAM/)
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(
      expect.stringContaining(CONTEXT_HELP.vram ?? ''),
    )
    expect(screen.getByLabelText('GPU layers')).toHaveAccessibleDescription(expect.stringContaining(GPU_HELP.vram ?? ''))
  })

  it('warns about a context longer than the model was trained for', async () => {
    const { user } = await openTuner()
    expect(screen.queryByText(/Longer than the/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '128K' }))
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(
      /Longer than the 40K tokens this model was trained on/,
    )
  })
})

describe('the tuner', () => {
  it('names the server the model is on', async () => {
    const { dialog } = await openTuner()
    expect(within(dialog).getByText(/^on/)).toHaveTextContent('on GPU Server')
  })

  it('saves the variant on that server', async () => {
    const { backend, onSaved, user } = await openTuner()
    await user.click(screen.getByRole('button', { name: '32K' }))
    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('qwen3:8b-32k'))
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: '/api/models/tune',
      query: { connection_id: 'gpu' },
      body: { model: 'qwen3:8b', name: 'qwen3:8b-32k', parameters: { num_ctx: 32768, temperature: 0.6, top_p: 0.95 } },
    })
  })
})
