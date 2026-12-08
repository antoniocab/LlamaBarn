import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import en from './locales/en.json'
import es from './locales/es.json'
import { fakeBackend, reply } from './test/backend'
import { benchmark, gpu, localModel } from './test/data'
import { renderApp } from './test/render'

/** A notification, found among the notifications (screen readers get a copy elsewhere). */
const notification = async (text: string, region = 'Notifications') =>
  within(await screen.findByRole('region', { name: region })).findByText(text)

function withModels() {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, {
    models: [
      localModel('qwen3:8b'),
      localModel('gemma3:4b', { family: 'gemma3' }),
      localModel('gpt-oss:120b-cloud', { remote_host: 'https://ollama.com:443', size: 384 }),
    ],
  })
  return backend
}

describe('benchmarking a model', () => {
  it('measures it, shows the result, and refreshes what is in memory', async () => {
    const backend = withModels()
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Benchmark qwen3:8b' }))

    const dialog = await screen.findByRole('dialog', { name: 'Speed of qwen3:8b' })
    expect(await within(dialog).findByText('42.3')).toBeInTheDocument()
    expect(within(dialog).getByText('Generation').nextSibling).toHaveTextContent('42.3tok/s')
    expect(within(dialog).getByText('Prompt processing').nextSibling).toHaveTextContent('512.5 tok/s')
    expect(within(dialog).getByText('Load time').nextSibling).toHaveTextContent('1.2 s')
    expect(within(dialog).getByText('Measured').nextSibling).toHaveTextContent('Dec 8, 2026')
    expect(dialog).toHaveTextContent('A short fixed prompt, 64 tokens generated at temperature 0.')
    // Guided mode says what each number means.
    expect(within(dialog).getByText(en['bench.generation_help'])).toBeInTheDocument()
    expect(within(dialog).getByText(en['bench.prompt_help'])).toBeInTheDocument()
    expect(within(dialog).getByText(en['bench.load_help'])).toBeInTheDocument()
    expect(within(dialog).getByRole('status')).toHaveTextContent('qwen3:8b on GPU Server: 42.3 tok/s')
    expect(backend.calls).toContainEqual({
      method: 'POST',
      path: '/api/models/benchmark',
      query: { connection_id: 'gpu' },
      body: { model: 'qwen3:8b' },
    })

    // Measuring loaded the model: the memory list is asked again and shows it.
    const memory = screen.getByRole('region', { name: 'In memory' })
    await waitFor(() => expect(within(memory).getByText('qwen3:8b')).toBeInTheDocument())

    // The table keeps the speed, which opens the result again.
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    const badge = screen.getByRole('button', { name: /^qwen3:8b: 42\.3 tok\/s in the last benchmark/ })
    expect(badge).toHaveTextContent('42.3 tok/s')
    await user.click(badge)
    expect(await screen.findByRole('dialog', { name: 'Speed of qwen3:8b' })).toHaveTextContent('512.5 tok/s')
    expect(backend.count('POST', '/api/models/benchmark')).toBe(1)
  })

  it('says it is measuring, one model at a time, and tells the result once closed', async () => {
    const backend = withModels()
    let finish = () => {}
    backend.on(
      'POST',
      '/api/models/benchmark',
      () => new Promise((resolve) => (finish = () => resolve(benchmark('qwen3:8b', { gen_tok_s: 61.04 })))),
    )
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Benchmark qwen3:8b' }))

    const dialog = await screen.findByRole('dialog', { name: 'Speed of qwen3:8b' })
    expect(within(dialog).getByRole('status')).toHaveTextContent('Measuring qwen3:8b…')
    expect(within(dialog).getByText(en['bench.running_help'])).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Measuring…' })).toHaveAttribute('aria-disabled', 'true')
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))

    const busy = screen.getByRole('button', { name: 'Measuring qwen3:8b…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    await user.click(busy)
    expect(screen.getByRole('button', { name: 'Benchmark gemma3:4b' })).toBeDisabled()
    expect(backend.count('POST', '/api/models/benchmark')).toBe(1)

    finish()
    // The dialog was closed: a notification brings the result.
    expect(await notification('qwen3:8b on GPU Server: 61.0 tok/s')).toBeVisible()
    expect(await screen.findByRole('button', { name: 'Benchmark qwen3:8b' })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('button', { name: 'Benchmark gemma3:4b' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^qwen3:8b: 61\.0 tok\/s/ })).toBeInTheDocument()
  })

  it('shows the results kept from before, and measures again from there', async () => {
    const backend = withModels()
    backend.server(gpu.id, { benchmarks: [benchmark('gemma3:4b', { gen_tok_s: 88.85, load_ms: 640 })] })
    const { user } = renderApp()
    const badge = await screen.findByRole('button', { name: /^gemma3:4b: 88\.9 tok\/s in the last benchmark/ })
    expect(screen.queryByRole('button', { name: /^qwen3:8b: .* in the last benchmark/ })).not.toBeInTheDocument()
    await user.click(badge)

    const dialog = await screen.findByRole('dialog', { name: 'Speed of gemma3:4b' })
    expect(within(dialog).getByText('Load time').nextSibling).toHaveTextContent('640 ms')
    await user.click(within(dialog).getByRole('button', { name: 'Run again' }))
    await waitFor(() => expect(within(dialog).getByText('Generation').nextSibling).toHaveTextContent('42.3tok/s'))
    expect(backend.count('POST', '/api/models/benchmark')).toBe(1)
  })

  it('says why a model can’t be measured', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('nomic-embed-text:latest', { family: 'nomic-bert' })] })
    backend.on('POST', '/api/models/benchmark', () =>
      reply(400, {
        detail: "nomic-embed-text:latest doesn't generate text (it's an embedding model), so there is no speed to measure.",
        code: 'benchmark_unsupported',
        params: { model: 'nomic-embed-text:latest' },
      }),
    )
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Benchmark nomic-embed-text:latest' }))

    const dialog = await screen.findByRole('dialog', { name: 'Speed of nomic-embed-text:latest' })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Couldn’t benchmark nomic-embed-text:latest: nomic-embed-text:latest doesn’t generate text (it’s an embedding model), so there is no speed to measure.',
    )
    expect(within(dialog).getByRole('button', { name: 'Run again' })).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByRole('button', { name: /in the last benchmark/ })).not.toBeInTheDocument()
  })

  it('says when the server is measuring already, from another tab', async () => {
    const backend = withModels()
    backend.on('POST', '/api/models/benchmark', () =>
      reply(409, {
        detail: 'A benchmark is already running on GPU Server. Try again once it finishes.',
        code: 'benchmark_busy',
        params: { server: 'GPU Server' },
      }),
    )
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: 'Medir la velocidad de qwen3:8b' }))

    const dialog = await screen.findByRole('dialog', { name: 'Velocidad de qwen3:8b' })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'No se pudo medir qwen3:8b: Ya hay una medición en curso en GPU Server. Vuelve a intentarlo cuando termine.',
    )
    expect(within(dialog).getByRole('button', { name: 'Repetir' })).not.toHaveAttribute('aria-disabled')
  })

  it('is not offered for cloud models', async () => {
    withModels()
    renderApp()
    await screen.findByRole('button', { name: 'Benchmark qwen3:8b' })
    expect(screen.queryByRole('button', { name: 'Benchmark gpt-oss:120b-cloud' })).not.toBeInTheDocument()
  })

  it('leaves the explanations out in expert mode', async () => {
    withModels()
    const { user } = renderApp({ expert: true })
    await user.click(await screen.findByRole('button', { name: 'Benchmark qwen3:8b' }))

    const dialog = await screen.findByRole('dialog', { name: 'Speed of qwen3:8b' })
    expect(await within(dialog).findByText('42.3')).toBeInTheDocument()
    expect(within(dialog).getByText('Prompt processing').nextSibling).toHaveTextContent('512.5 tok/s')
    expect(dialog).toHaveTextContent('A short fixed prompt, 64 tokens generated at temperature 0.')
    for (const key of ['bench.generation_help', 'bench.prompt_help', 'bench.load_help', 'bench.method_help'] as const) {
      expect(within(dialog).queryByText(en[key], { exact: false })).not.toBeInTheDocument()
    }
  })

  it('in Spanish', async () => {
    withModels()
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: 'Medir la velocidad de qwen3:8b' }))

    const dialog = await screen.findByRole('dialog', { name: 'Velocidad de qwen3:8b' })
    expect(await within(dialog).findByText('42,3')).toBeInTheDocument()
    expect(within(dialog).getByText('Generación').nextSibling).toHaveTextContent('42,3tok/s')
    expect(within(dialog).getByText('Procesado del prompt').nextSibling).toHaveTextContent('512,5 tok/s')
    expect(within(dialog).getByText('Tiempo de carga').nextSibling).toHaveTextContent('1,2 s')
    expect(within(dialog).getByText(es['bench.load_help'])).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Un prompt corto y fijo, 64 tokens generados con temperatura 0.')
    await user.click(within(dialog).getByRole('button', { name: 'Hecho' }))
    expect(screen.getByRole('button', { name: /^qwen3:8b: 42,3 tok\/s en la última medición/ })).toBeInTheDocument()
  })
})
