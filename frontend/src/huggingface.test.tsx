import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import en from './locales/en.json'
import es from './locales/es.json'
import { SEARCH_DEBOUNCE_MS } from './lib/useHuggingFace'
import { fakeBackend, reply } from './test/backend'
import { gpu, huggingFaceFiles, huggingFaceModel } from './test/data'
import { renderApp } from './test/render'

/** Open the Pull dialog, then the Hugging Face search in it. */
async function openSearch(options: Parameters<typeof renderApp>[0] = {}) {
  const spanish = options.locale === 'es'
  const view = renderApp(options)
  await view.user.click(await screen.findByRole('button', { name: spanish ? 'Descargar modelo' : 'Pull model' }))
  const dialog = screen.getByRole('dialog', {
    name: spanish ? 'Descargar un modelo en GPU Server' : 'Pull a model to GPU Server',
  })
  const toggle = within(dialog).getByRole('button', { name: spanish ? 'Buscar en Hugging Face' : 'Search Hugging Face' })
  await view.user.click(toggle)
  return { ...view, dialog, toggle, search: within(dialog).getByRole('searchbox') }
}

describe('searching Hugging Face from the Pull dialog', () => {
  it('finds GGUF repositories and pulls a quantization in a click', async () => {
    const backend = fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Pull model' }))
    const dialog = screen.getByRole('dialog', { name: 'Pull a model to GPU Server' })
    // Typing a name stays the quick way: the search starts closed.
    expect(within(dialog).getByLabelText('Model name')).toHaveFocus()
    const toggle = within(dialog).getByRole('button', { name: 'Search Hugging Face' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(within(dialog).queryByRole('searchbox')).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const search = within(dialog).getByRole('searchbox', { name: 'Search GGUF models on Hugging Face' })
    expect(search).toHaveFocus()
    expect(search).toHaveAccessibleDescription(en['hf.hint'])

    // One request once typing pauses, not one per letter.
    await user.type(search, 'qwen3 8b')
    const results = await within(dialog).findByRole('list', { name: 'Repositories' })
    expect(backend.count('GET', '/api/huggingface/search')).toBe(1)
    expect(backend.calls).toContainEqual({
      method: 'GET',
      path: '/api/huggingface/search',
      query: { q: 'qwen3 8b', limit: '10' },
      body: undefined,
    })
    expect(within(dialog).getByRole('status')).toHaveTextContent('2 GGUF repositories, most downloaded first')
    const repositories = within(results).getAllByRole('button')
    expect(repositories).toHaveLength(2)
    expect(repositories[0]).toHaveTextContent(/^Qwen\/Qwen3-8B-GGUFUpdated .*883\.2K downloads426 likes$/)
    expect(repositories[1]).toHaveTextContent(/^unsloth\/Qwen3-8B-GGUF.*225\.3K downloads165 likes$/)

    await user.click(repositories[1])
    expect(within(dialog).getByRole('button', { name: 'Back to results' })).toHaveFocus()
    const files = await within(dialog).findByRole('list', { name: 'Quantizations of unsloth/Qwen3-8B-GGUF' })
    expect(backend.calls).toContainEqual(
      expect.objectContaining({ path: '/api/huggingface/files', query: { repo: 'unsloth/Qwen3-8B-GGUF' } }),
    )
    expect(within(dialog).getByRole('status')).toHaveTextContent('4 quantizations')
    expect(within(dialog).getByRole('link', { name: 'unsloth/Qwen3-8B-GGUF on Hugging Face (new tab)' })).toHaveAttribute(
      'href',
      'https://huggingface.co/unsloth/Qwen3-8B-GGUF',
    )
    // Guided mode says which quantization to start with.
    expect(within(dialog).getByText(en['hf.q4_note'])).toBeInTheDocument()
    const [q2, q4, q8, bf16] = within(files).getAllByRole('listitem')
    expect(within(q2).getByText('Q2_K')).toBeInTheDocument()
    expect(within(q2).getByText('3.3 GB')).toBeInTheDocument()
    expect(within(q2).queryByText('Balanced')).not.toBeInTheDocument()
    expect(within(q4).getByText('Balanced')).toBeInTheDocument()
    expect(within(q4).getByText('5.0 GB')).toBeInTheDocument()
    expect(within(q4).getByText('Qwen3-8B-Q4_K_M.gguf')).toBeInTheDocument()
    expect(within(q8).getByText('8.7 GB')).toBeInTheDocument()
    // A model split in parts counts as one, with the size of all of them.
    expect(within(bf16).getByText('2 parts')).toBeInTheDocument()
    expect(within(bf16).getByText('16.4 GB')).toBeInTheDocument()

    await user.click(within(q4).getByRole('button', { name: 'Pull hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' }))
    expect(
      await within(dialog).findByRole('progressbar', {
        name: 'Download progress for hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M to GPU Server',
      }),
    ).toBeInTheDocument()
    expect(backend.pulls).toEqual([
      expect.objectContaining({ connectionId: 'gpu', model: 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' }),
    ])

    // The search outlives the download: another quantization is a click away.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel download' }))
    await user.click(await within(dialog).findByRole('button', { name: 'Pull another model' }))
    expect(within(dialog).getByLabelText('Model name')).toHaveValue('hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M')
    expect(within(dialog).getByRole('list', { name: 'Quantizations of unsloth/Qwen3-8B-GGUF' })).toBeInTheDocument()
    expect(backend.count('GET', '/api/huggingface/search')).toBe(1)
    expect(backend.count('GET', '/api/huggingface/files')).toBe(1)
  })

  it('goes back to the results, to the repository it came from', async () => {
    const backend = fakeBackend([gpu])
    const { user, dialog, search } = await openSearch()
    await user.type(search, 'qwen3')
    const results = await within(dialog).findByRole('list', { name: 'Repositories' })
    await user.click(within(results).getByRole('button', { name: /^unsloth\/Qwen3-8B-GGUF/ }))
    await within(dialog).findByRole('list', { name: 'Quantizations of unsloth/Qwen3-8B-GGUF' })

    await user.click(within(dialog).getByRole('button', { name: 'Back to results' }))
    expect(within(dialog).getByRole('button', { name: /^unsloth\/Qwen3-8B-GGUF/ })).toHaveFocus()
    expect(within(dialog).queryByRole('list', { name: /^Quantizations/ })).not.toBeInTheDocument()
    expect(backend.count('GET', '/api/huggingface/search')).toBe(1)

    // Closing the search hides it; opening it again finds it as it was.
    const toggle = within(dialog).getByRole('button', { name: 'Search Hugging Face' })
    await user.click(toggle)
    expect(within(dialog).queryByRole('searchbox')).not.toBeInTheDocument()
    await user.click(toggle)
    expect(within(dialog).getByRole('searchbox')).toHaveValue('qwen3')
    expect(within(dialog).getByRole('list', { name: 'Repositories' })).toBeInTheDocument()
  })

  it('waits for two letters, and says when nothing matches', async () => {
    const backend = fakeBackend([gpu])
    const { user, dialog, search } = await openSearch()
    await user.type(search, 'q')
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS + 100))
    expect(backend.count('GET', '/api/huggingface/search')).toBe(0)

    await user.clear(search)
    await user.type(search, 'llama-9000')
    // Shown, and announced.
    await waitFor(() =>
      expect(within(dialog).getByRole('status')).toHaveTextContent('No GGUF repository matches “llama-9000”.'),
    )
    expect(within(dialog).getAllByText('No GGUF repository matches “llama-9000”.')).toHaveLength(2)
    expect(within(dialog).queryByRole('list', { name: 'Repositories' })).not.toBeInTheDocument()
  })

  it('explains why it couldn’t search, and searches again', async () => {
    const backend = fakeBackend([gpu])
    let online = false
    backend.on('GET', '/api/huggingface/search', () =>
      online
        ? { models: [huggingFaceModel('unsloth/Qwen3-8B-GGUF')] }
        : reply(502, { detail: 'Couldn’t reach Hugging Face.', code: 'huggingface_unreachable', params: {} }),
    )
    const { user, dialog, search } = await openSearch()
    await user.type(search, 'qwen3')
    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(en['error.huggingface_unreachable'])

    online = true
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await within(dialog).findByRole('list', { name: 'Repositories' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('status')).toHaveTextContent('1 GGUF repository, most downloaded first')
    expect(backend.count('GET', '/api/huggingface/search')).toBe(2)
  })

  it('says when a repository can’t be read, or may refuse the download', async () => {
    const backend = fakeBackend([gpu])
    backend.huggingFace.files['unsloth/gemma-3-4b-it-GGUF'] = huggingFaceFiles('unsloth/gemma-3-4b-it-GGUF', {
      gated: true,
    })
    const { user, dialog, search } = await openSearch()
    await user.type(search, 'gguf')
    const results = await within(dialog).findByRole('list', { name: 'Repositories' })
    expect(within(results).getAllByRole('button')).toHaveLength(3)

    // The fake has no files for this one: Hugging Face doesn't know it.
    await user.click(within(results).getByRole('button', { name: /^Qwen\/Qwen3-8B-GGUF/ }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'There’s no public model Qwen/Qwen3-8B-GGUF on Hugging Face.',
    )

    await user.click(within(dialog).getByRole('button', { name: 'Back to results' }))
    await user.click(within(dialog).getByRole('button', { name: /^unsloth\/gemma-3-4b-it-GGUF/ }))
    expect(await within(dialog).findByText(en['hf.gated'])).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Pull hf.co/unsloth/gemma-3-4b-it-GGUF:Q4_K_M' })).toBeEnabled()
  })

  it('keeps to the facts in expert mode', async () => {
    fakeBackend([gpu])
    const { user, dialog, search } = await openSearch({ expert: true })
    expect(search).not.toHaveAccessibleDescription()
    expect(within(dialog).queryByText(en['hf.hint'])).not.toBeInTheDocument()

    await user.type(search, 'unsloth qwen3')
    await user.click(await within(dialog).findByRole('button', { name: /^unsloth\/Qwen3-8B-GGUF/ }))
    const files = await within(dialog).findByRole('list', { name: 'Quantizations of unsloth/Qwen3-8B-GGUF' })
    expect(within(dialog).queryByText(en['hf.q4_note'])).not.toBeInTheDocument()
    expect(within(files).queryByText('Balanced')).not.toBeInTheDocument()
    expect(within(files).getByText('2 parts')).toBeInTheDocument()
  })

  it('in Spanish', async () => {
    const backend = fakeBackend([gpu])
    const { user, dialog, search } = await openSearch({ locale: 'es' })
    expect(search).toHaveAccessibleName('Buscar modelos GGUF en Hugging Face')
    expect(search).toHaveAccessibleDescription(es['hf.hint'])

    await user.type(search, 'qwen3 8b')
    const results = await within(dialog).findByRole('list', { name: 'Repositorios' })
    expect(within(dialog).getByRole('status')).toHaveTextContent('2 repositorios GGUF, los más descargados primero')
    const repository = within(results).getByRole('button', { name: /^unsloth\/Qwen3-8B-GGUF/ })
    expect(repository).toHaveTextContent(/Actualizado .*225,3 mil descargas165 me gusta$/)

    await user.click(repository)
    expect(within(dialog).getByRole('button', { name: 'Volver a los resultados' })).toHaveFocus()
    const files = await within(dialog).findByRole('list', { name: 'Cuantizaciones de unsloth/Qwen3-8B-GGUF' })
    expect(within(dialog).getByText(es['hf.q4_note'])).toBeInTheDocument()
    const [, q4, , bf16] = within(files).getAllByRole('listitem')
    expect(within(q4).getByText('Equilibrada')).toBeInTheDocument()
    expect(within(q4).getByText('5,0 GB')).toBeInTheDocument()
    expect(within(bf16).getByText('2 partes')).toBeInTheDocument()

    await user.click(within(q4).getByRole('button', { name: 'Descargar hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' }))
    expect(
      await within(dialog).findByRole('progressbar', {
        name: 'Progreso de la descarga de hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M en GPU Server',
      }),
    ).toBeInTheDocument()
    expect(backend.pulls[0]).toMatchObject({ model: 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' })
  })
})
