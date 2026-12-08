import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { EXPERT_KEY } from './lib/expertMode'
import en from './locales/en.json'
import { fakeBackend } from './test/backend'
import { gpu, laptop, localModel, runningModel } from './test/data'
import { renderApp } from './test/render'

const expertSwitch = () => screen.getByRole('switch', { name: 'Expert mode' })

/** A server with a model in memory and another on disk, ready to show. */
async function dashboard(options: { expert?: boolean } = {}) {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, {
    models: [localModel('qwen3:8b'), localModel('gemma3:4b', { family: 'gemma3' })],
    running: [runningModel('qwen3:8b')],
  })
  const view = renderApp(options)
  await screen.findByRole('button', { name: 'Configure gemma3:4b' })
  await within(screen.getByRole('region', { name: 'In memory' })).findByText('qwen3:8b')
  return { backend, ...view }
}

describe('guided mode', () => {
  it('is how LlamaBarn starts', async () => {
    await dashboard()
    expect(expertSwitch()).not.toBeChecked()
    expect(expertSwitch()).toHaveAccessibleDescription(en['expert.description'])
  })

  it('explains memory and quantization in Learn more sections', async () => {
    const { user } = await dashboard()
    const memory = screen.getByText(en['memory.learn'])
    const quantization = screen.getByText(en['models.learn'])
    const firstParagraph = (text: string) => text.split('\n\n')[0]
    expect(screen.getByText(firstParagraph(en['learn.memory']))).not.toBeVisible()
    await user.click(memory)
    expect(screen.getByText(firstParagraph(en['learn.memory']))).toBeVisible()
    await user.click(quantization)
    expect(screen.getByText(firstParagraph(en['learn.quantization']))).toBeVisible()
    expect(en['learn.quantization']).toMatch(/Q4_K_M/)
    expect(en['learn.quantization']).toMatch(/Q8_0/)
  })

  it('explains tags and Hugging Face when pulling', async () => {
    const { user } = await dashboard()
    await user.click(screen.getByRole('button', { name: 'Pull model' }))
    const dialog = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    expect(within(dialog).getByLabelText('Model name')).toHaveAccessibleDescription(/Add a tag to choose a size/)
    expect(within(dialog).getByRole('button', { name: 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' })).toBeInTheDocument()
    await user.click(within(dialog).getByText(en['pull.learn']))
    expect(within(dialog).getByText(/^From Hugging Face, write hf\.co\//)).toBeVisible()
  })
})

describe('expert mode', () => {
  it('is turned on from the top bar and remembered', async () => {
    const { user, unmount } = await dashboard()
    await user.click(expertSwitch())
    expect(expertSwitch()).toBeChecked()
    expect(localStorage.getItem(EXPERT_KEY)).toBe('true')

    unmount()
    const again = await dashboard()
    expect(expertSwitch()).toBeChecked()
    await again.user.click(expertSwitch())
    expect(localStorage.getItem(EXPERT_KEY)).toBe('false')
  })

  it('hides the Learn more sections and secondary hints', async () => {
    const { user } = await dashboard()
    await user.click(expertSwitch())
    expect(screen.queryByText(en['memory.learn'])).not.toBeInTheDocument()
    expect(screen.queryByText(en['models.learn'])).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Pull model' }))
    const dialog = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    expect(within(dialog).getByLabelText('Model name')).not.toHaveAccessibleDescription()
    expect(within(dialog).queryByText(en['pull.learn'])).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'qwen3:8b' })).not.toBeInTheDocument()
  })

  it('still says what is wrong with a model name', async () => {
    const { user } = await dashboard({ expert: true })
    await user.click(screen.getByRole('button', { name: 'Pull model' }))
    const dialog = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    await user.type(within(dialog).getByLabelText('Model name'), 'qwen 3')
    await user.click(within(dialog).getByRole('button', { name: 'Pull' }))
    expect(within(dialog).getByLabelText('Model name')).toHaveAccessibleDescription(en['pull.name_invalid'])
  })

  it('leaves out the form’s hints, not its problems', async () => {
    const { user } = await dashboard({ expert: true })
    await user.click(screen.getByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Add Connection' }))
    const dialog = screen.getByRole('dialog', { name: 'Add an Ollama server' })
    const name = within(dialog).getByLabelText('Name')
    expect(name).not.toHaveAccessibleDescription()
    expect(within(dialog).getByLabelText('Ollama URL')).not.toHaveAccessibleDescription()
    // The chat URL's hint says how to write it: it stays.
    expect(within(dialog).getByLabelText(/^Chat URL/)).toHaveAccessibleDescription(/becomes the model’s name/)

    await user.type(name, 'GPU Server')
    await user.type(within(dialog).getByLabelText('Ollama URL'), 'gpu.lan')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(name).toHaveAccessibleDescription('Error: There’s already a server named “GPU Server”.')
    expect(within(dialog).getByLabelText('Ollama URL')).toHaveAccessibleDescription(
      'Error: Start the URL with http:// or https://, e.g. http://192.168.1.50:11434.',
    )
  })

  it('still says why a server is offline', async () => {
    const backend = fakeBackend([gpu, laptop])
    backend.server(gpu.id, { online: false })
    renderApp({ expert: true })
    expect(await screen.findByRole('heading', { name: 'GPU Server is offline' })).toBeInTheDocument()
    expect(screen.getByText('Connection refused by 192.168.1.50:11434.')).toBeInTheDocument()
    expect(screen.getByText(/^Ollama isn’t listening there\./)).toBeInTheDocument()
    // The tip about Wake-on-LAN is a secondary hint.
    expect(screen.queryByText(en['offline.add_mac'])).not.toBeInTheDocument()
  })

  it('is called Modo experto in Spanish', async () => {
    fakeBackend([gpu])
    renderApp({ locale: 'es' })
    expect(await screen.findByRole('switch', { name: 'Modo experto' })).not.toBeChecked()
  })
})
