import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import en from './locales/en.json'
import es from './locales/es.json'
import { fakeBackend, reply } from './test/backend'
import { gpu, localModel, runningModel } from './test/data'
import { renderApp } from './test/render'

/** A notification, found among the notifications (screen readers get a copy elsewhere). */
const notification = async (text: string, region = 'Notifications') =>
  within(await screen.findByRole('region', { name: region })).findByText(text)

const table = () => screen.getByRole('table')

function withModels(names = ['qwen3:8b', 'gemma3:4b']) {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, { models: names.map((name) => localModel(name)) })
  return backend
}

async function openDuplicate(model = 'qwen3:8b', options?: Parameters<typeof renderApp>[0]) {
  const view = renderApp(options)
  await view.user.click(await screen.findByRole('button', { name: `Duplicate ${model}` }))
  const dialog = screen.getByRole('dialog', { name: `Duplicate ${model}` })
  return { ...view, dialog, name: within(dialog).getByRole('textbox', { name: 'Name of the copy' }) }
}

describe('duplicating a model', () => {
  it('saves it under a new name, suggested, and shows the copy', async () => {
    const backend = withModels()
    const { dialog, name, user } = await openDuplicate()
    expect(dialog).toHaveTextContent('Saves a copy of qwen3:8b on GPU Server under another name.')
    expect(within(dialog).getByText(en['duplicate.explain'])).toBeInTheDocument()
    expect(name).toHaveValue('qwen3:8b-copy')
    expect(name).toHaveFocus()
    expect(name).not.toHaveAccessibleDescription()
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }))

    expect(await notification('Duplicated qwen3:8b as qwen3:8b-copy on GPU Server')).toBeVisible()
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: '/api/models/copy',
      query: { connection_id: 'gpu' },
      body: { source: 'qwen3:8b', destination: 'qwen3:8b-copy' },
    })
    expect(dialog).not.toBeVisible()
    // The table is read again: the copy is there, highlighted, next to the original.
    const copy = await within(table()).findByText('qwen3:8b-copy')
    expect(copy.closest('tr')).toHaveClass('row-new')
    expect(within(table()).getByText('qwen3:8b').closest('tr')).not.toHaveClass('row-new')
    expect(backend.count('POST', '/api/unload')).toBe(0)
  })

  it('suggests a name that no model has yet', async () => {
    withModels(['qwen3:8b', 'qwen3:8b-copy', 'llama3:latest'])
    const first = await openDuplicate()
    expect(first.name).toHaveValue('qwen3:8b-copy-2')
    await first.user.click(within(first.dialog).getByRole('button', { name: 'Cancel' }))

    // The tag "latest" makes way for the suffix.
    await first.user.click(screen.getByRole('button', { name: 'Duplicate llama3:latest' }))
    const dialog = screen.getByRole('dialog', { name: 'Duplicate llama3:latest' })
    expect(within(dialog).getByRole('textbox', { name: 'Name of the copy' })).toHaveValue('llama3:copy')
  })

  it('checks the name as it is typed', async () => {
    const backend = withModels()
    const { dialog, name, user } = await openDuplicate()
    const submit = () => within(dialog).getByRole('button', { name: /^(Duplicate|Replace model)$/ })

    await user.clear(name)
    expect(name).toHaveAccessibleDescription('Give the copy a name.')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(submit()).toBeDisabled()

    await user.type(name, 'my copy')
    expect(name).toHaveAccessibleDescription(en['tuner.name_invalid'])
    expect(submit()).toBeDisabled()

    await user.clear(name)
    await user.type(name, 'QWEN3:8b')
    expect(name).toHaveAccessibleDescription('That’s the name it already has: choose another one.')
    expect(submit()).toBeDisabled()

    await user.clear(name)
    await user.type(name, 'qwen3:8b-fast')
    expect(name).not.toHaveAccessibleDescription()
    expect(name).not.toHaveAttribute('aria-invalid')
    expect(submit()).toBeEnabled()
    expect(backend.count('POST', '/api/models/copy')).toBe(0)
  })

  it('warns before replacing a model, and unloads it if it is in memory', async () => {
    const backend = withModels()
    backend.server(gpu.id, { running: [runningModel('gemma3:4b')] })
    const { dialog, name, user } = await openDuplicate()
    await user.clear(name)
    await user.type(name, 'gemma3:4b')
    expect(name).toHaveAccessibleDescription(
      'gemma3:4b already exists. Duplicating replaces it. It’s loaded in memory now: duplicating unloads it.',
    )
    expect(name).not.toHaveAttribute('aria-invalid')
    await user.click(within(dialog).getByRole('button', { name: 'Replace model' }))

    expect(await notification('Duplicated qwen3:8b as gemma3:4b on GPU Server')).toBeVisible()
    const copy = backend.calls.findIndex((call) => call.path === '/api/models/copy')
    const unload = backend.calls.findIndex((call) => call.path === '/api/unload')
    expect(unload).toBeGreaterThan(copy)
    expect(backend.calls[unload]).toMatchObject({ query: { connection_id: 'gpu' }, body: { model: 'gemma3:4b' } })
    await waitFor(() =>
      expect(within(screen.getByRole('region', { name: 'In memory' })).queryByText('gemma3:4b')).not.toBeInTheDocument(),
    )
  })

  it('says why a copy failed, and lets it be tried again', async () => {
    const backend = withModels()
    backend.on('POST', '/api/models/copy', () => reply(404, { detail: "model 'qwen3:8b' not found" }))
    const { dialog, user } = await openDuplicate()
    await user.click(within(dialog).getByRole('button', { name: 'Duplicate' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent("model 'qwen3:8b' not found")
    expect(dialog).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Duplicate' })).toBeEnabled()
    expect(within(table()).queryByText('qwen3:8b-copy')).not.toBeInTheDocument()
  })

  it('leaves the explanation out in expert mode, not the warnings', async () => {
    withModels()
    const { dialog, name, user } = await openDuplicate('qwen3:8b', { expert: true })
    expect(within(dialog).queryByText(en['duplicate.explain'])).not.toBeInTheDocument()
    await user.clear(name)
    await user.type(name, 'gemma3:4b')
    expect(name).toHaveAccessibleDescription('gemma3:4b already exists. Duplicating replaces it.')
  })

  it('in Spanish', async () => {
    withModels()
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: 'Duplicar qwen3:8b' }))
    const dialog = screen.getByRole('dialog', { name: 'Duplicar qwen3:8b' })
    expect(dialog).toHaveTextContent('Guarda una copia de qwen3:8b en GPU Server con otro nombre.')
    expect(within(dialog).getByText(es['duplicate.explain'])).toBeInTheDocument()
    const name = within(dialog).getByRole('textbox', { name: 'Nombre de la copia' })
    await user.clear(name)
    expect(name).toHaveAccessibleDescription('Ponle un nombre a la copia.')
    await user.type(name, 'qwen3:8b-es')
    await user.click(within(dialog).getByRole('button', { name: 'Duplicar' }))
    expect(await notification('qwen3:8b duplicado como qwen3:8b-es en GPU Server', 'Notificaciones')).toBeVisible()
  })
})
