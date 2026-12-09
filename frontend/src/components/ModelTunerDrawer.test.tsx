import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Connection, ModelDetails } from '../lib/api'
import { ExpertModeProvider } from '../lib/expertMode'
import { I18nProvider } from '../lib/i18n'
import { EDITED, SLIDERS } from '../lib/presets'
import en from '../locales/en.json'
import es from '../locales/es.json'
import { fakeBackend, type FakeBackend } from '../test/backend'
import { gpu, localModel, modelDetails } from '../test/data'
import { ModelTunerDrawer } from './ModelTunerDrawer'

interface TunerOptions {
  details?: Partial<ModelDetails>
  locale?: 'en' | 'es'
  expert?: boolean
  /** Names of the models loaded in memory. */
  loaded?: string[]
  /** The VRAM and RAM set for the server. */
  memory?: Partial<Pick<Connection, 'vram_gb' | 'ram_gb'>>
}

async function openTuner({ details = {}, locale = 'en', expert = false, loaded = [], memory = {} }: TunerOptions = {}) {
  const server = { ...gpu, ...memory }
  const backend = fakeBackend([server])
  backend.server(gpu.id, { details: { 'qwen3:8b': modelDetails('qwen3:8b', { context_length: 40960, ...details }) } })
  const onSaved = vi.fn()
  const user = userEvent.setup()
  render(
    <I18nProvider locale={locale}>
      <ExpertModeProvider expert={expert}>
        <ModelTunerDrawer
          connection={server}
          target={{ model: localModel('qwen3:8b'), session: 1 }}
          open
          existing={[localModel('qwen3:8b')]}
          loaded={new Set(loaded)}
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </ExpertModeProvider>
    </I18nProvider>,
  )
  const dialog = screen.getByRole('dialog')
  await within(dialog).findByLabelText((locale === 'es' ? es : en)['param.num_ctx'])
  return { backend, dialog, onSaved, user }
}

function tuneBody(backend: FakeBackend) {
  return backend.calls.find((call) => call.path === '/api/models/tune')?.body
}

/** A "Learn more" section, by what it is about. */
function learnMore(topic: string) {
  return screen.getByText(
    (_, element) => element?.tagName === 'SUMMARY' && element.textContent === `${en['common.learn_more']}: ${topic}`,
  )
}

describe('parameter help', () => {
  it('explains each setting, Min P included', async () => {
    await openTuner()
    expect(SLIDERS.map((spec) => spec.key)).toContain('min_p')
    for (const spec of SLIDERS) {
      expect(screen.getByRole('slider', { name: en[`param.${spec.key}`] })).toHaveAccessibleDescription(
        en[`help.${spec.key}`],
      )
    }
    expect(screen.getByLabelText(en['param.num_ctx'])).toHaveAccessibleDescription(
      expect.stringContaining(en['help.num_ctx']),
    )
    expect(screen.getByLabelText(en['param.num_gpu'])).toHaveAccessibleDescription(
      expect.stringContaining(en['help.num_gpu']),
    )
  })

  it('warns that a longer context and more GPU layers take VRAM', async () => {
    await openTuner()
    expect(en['help.num_ctx_vram']).toMatch(/VRAM/)
    expect(en['help.num_gpu_vram']).toMatch(/VRAM/)
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(
      expect.stringContaining(en['help.num_ctx_vram']),
    )
    expect(screen.getByLabelText('GPU layers')).toHaveAccessibleDescription(
      expect.stringContaining(en['help.num_gpu_vram']),
    )
  })

  it('warns about a context longer than the model was trained for', async () => {
    const { user } = await openTuner()
    expect(screen.queryByText(/Longer than the/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '128K' }))
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(
      /Longer than the 40K tokens this model was trained on/,
    )
  })

  it('has a Learn more section for every setting and for the system prompt', async () => {
    const { user } = await openTuner()
    for (const key of EDITED) {
      const summary = learnMore(en[`param.${key}`])
      const firstParagraph = en[`learn.${key}`].split('\n\n')[0]
      expect(summary.closest('details')).toHaveTextContent(firstParagraph)
    }
    expect(learnMore(en['tuner.system']).closest('details')).toHaveTextContent(en['learn.system'].split('\n\n')[0])

    const minP = learnMore('Min P')
    const paragraph = screen.getByText(en['learn.min_p'].split('\n\n')[0])
    expect(paragraph).not.toBeVisible()
    await user.click(minP)
    expect(paragraph).toBeVisible()
  })
})

describe('expert mode', () => {
  it('leaves out the explanations', async () => {
    await openTuner({ expert: true })
    for (const spec of SLIDERS) {
      expect(screen.getByRole('slider', { name: en[`param.${spec.key}`] })).not.toHaveAccessibleDescription()
    }
    expect(screen.getByLabelText('Context length')).not.toHaveAccessibleDescription()
    expect(screen.queryByText(en['help.num_ctx_vram'])).not.toBeInTheDocument()
    expect(screen.queryByText(en['help.num_gpu_vram'])).not.toBeInTheDocument()
    expect(screen.queryByText(en['help.system'])).not.toBeInTheDocument()
    expect(screen.queryByText(en['tuner.new_model'])).not.toBeInTheDocument()
    expect(screen.queryByText(new RegExp(en['common.learn_more']))).not.toBeInTheDocument()
  })

  it('still warns about a context longer than the model was trained for', async () => {
    const { user } = await openTuner({ expert: true })
    await user.click(screen.getByRole('button', { name: '128K' }))
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(
      /Longer than the 40K tokens this model was trained on/,
    )
  })

  it('still warns before replacing a model, and about a name that can’t be used', async () => {
    const { user } = await openTuner({ expert: true, loaded: ['qwen3:8b'] })
    const name = screen.getByRole('textbox', { name: 'Save as' })
    await user.clear(name)
    await user.type(name, 'qwen3:8b')
    expect(name).toHaveAccessibleDescription(/This replaces qwen3:8b itself/)
    expect(name).toHaveAccessibleDescription(expect.stringContaining(en['tuner.replaces_loaded']))
    await user.type(name, ' copy')
    expect(name).toHaveAccessibleDescription(en['tuner.name_invalid'])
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

  it('reads Min P from the model and saves a new one', async () => {
    const { backend, onSaved, user } = await openTuner({ details: { parameters: { min_p: 0.1 } } })
    const minP = screen.getByRole('textbox', { name: 'Min P' })
    expect(minP).toHaveValue('0.1')
    expect(screen.getByRole('slider', { name: 'Min P' })).toHaveValue('0.1')
    await user.clear(minP)
    await user.type(minP, '0.05')
    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(tuneBody(backend)).toMatchObject({ parameters: { min_p: 0.05 } })
  })

  it('leaves Min P out when neither the model nor the person sets it', async () => {
    const { backend, onSaved, user } = await openTuner()
    expect(screen.getByRole('textbox', { name: 'Min P' })).toHaveAttribute('placeholder', '0')
    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(tuneBody(backend)).toEqual({
      model: 'qwen3:8b',
      name: 'qwen3:8b-tuned',
      parameters: { temperature: 0.6, top_p: 0.95 },
    })
  })
})

describe('the system prompt', () => {
  it('can be cleared', async () => {
    const { backend, onSaved, user } = await openTuner({ details: { system: 'You are terse.' } })
    const prompt = screen.getByRole('textbox', { name: 'System prompt' })
    expect(prompt).toHaveValue('You are terse.')
    await user.clear(prompt)
    expect(screen.getByText('System prompt').parentElement).toHaveTextContent('Changed')
    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(tuneBody(backend)).toMatchObject({ system: '' })
  })

  it('is left as the model has it when untouched', async () => {
    const { backend, onSaved, user } = await openTuner({ details: { system: 'You are terse.' } })
    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(tuneBody(backend)).not.toHaveProperty('system')
  })

  it('is sent when changed', async () => {
    const { backend, onSaved, user } = await openTuner({ details: { system: 'You are terse.' } })
    await user.type(screen.getByRole('textbox', { name: 'System prompt' }), ' Use British English.')
    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(tuneBody(backend)).toMatchObject({ system: 'You are terse. Use British English.' })
  })
})

describe('replacing a model', () => {
  it('warns that a model loaded in memory is unloaded', async () => {
    const { user } = await openTuner({ loaded: ['qwen3:8b'] })
    const name = screen.getByRole('textbox', { name: 'Save as' })
    await user.clear(name)
    await user.type(name, 'QWEN3:8b')
    expect(screen.getByRole('button', { name: 'Replace model' })).toBeEnabled()
    expect(name).toHaveAccessibleDescription(expect.stringContaining(en['tuner.replaces_loaded']))
  })

  it('says nothing about memory when the model isn’t loaded', async () => {
    const { user } = await openTuner()
    const name = screen.getByRole('textbox', { name: 'Save as' })
    await user.clear(name)
    await user.type(name, 'qwen3:8b')
    expect(name).toHaveAccessibleDescription(/This replaces qwen3:8b itself/)
    expect(name).not.toHaveAccessibleDescription(expect.stringContaining(en['tuner.replaces_loaded']))
  })
})

describe('in Spanish', () => {
  it('names and explains the settings in Spanish', async () => {
    await openTuner({ locale: 'es' })
    expect(screen.getByRole('heading', { name: /Configurar/ })).toBeInTheDocument()
    for (const spec of SLIDERS) {
      expect(screen.getByRole('slider', { name: es[`param.${spec.key}`] })).toHaveAccessibleDescription(
        es[`help.${spec.key}`],
      )
    }
    expect(screen.getByRole('button', { name: 'Guardar variante' })).toBeInTheDocument()
    expect(screen.getByText(/^en/)).toHaveTextContent('en GPU Server')
  })

  it('writes decimals with a comma and understands both signs', async () => {
    const { backend, onSaved, user } = await openTuner({ locale: 'es' })
    expect(screen.getByRole('textbox', { name: 'Temperatura' })).toHaveValue('0,6')
    expect(screen.getByRole('textbox', { name: 'Penalización por repetición' })).toHaveAttribute('placeholder', '1,1')
    await user.type(screen.getByRole('textbox', { name: 'Min P' }), '0,05')
    await user.clear(screen.getByRole('textbox', { name: 'Top P' }))
    await user.type(screen.getByRole('textbox', { name: 'Top P' }), '0.9')
    await user.click(screen.getByRole('button', { name: 'Guardar variante' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(tuneBody(backend)).toMatchObject({ parameters: { min_p: 0.05, top_p: 0.9 } })
  })
})

describe('layers and memory', () => {
  it('says how many layers the model has, next to the GPU layers', async () => {
    await openTuner()
    expect(screen.getByText('of 36 layers in total')).toBeInTheDocument()
    expect(screen.getByLabelText(en['param.num_gpu'])).toHaveAccessibleDescription(
      expect.stringContaining('of 36 layers in total'),
    )
  })

  it('estimates the memory of the context chosen, as it changes', async () => {
    const { user } = await openTuner()
    // The model leaves the context to Ollama: nothing to estimate yet.
    expect(screen.queryByRole('group', { name: 'Estimated memory' })).not.toBeInTheDocument()
    expect(screen.getByText(en['estimate.pick'])).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '32K' }))
    const estimate = screen.getByRole('group', { name: 'Estimated memory' })
    // 36 layers × 8 key/value heads × (128 + 128) × 32,768 tokens × 2 bytes = 4.5 GB (of 1024³ bytes),
    // on top of the model's 5.2 billion bytes, 4.8 GB.
    // Asked again each time: clearing the context takes the estimate away for a moment.
    const value = (label: string) =>
      within(screen.getByRole('group', { name: 'Estimated memory' })).getByText(label).nextSibling
    expect(value('Model on disk')).toHaveTextContent('4.8 GB')
    expect(value('KV cache')).toHaveTextContent('4.5 GB')
    expect(value('Total')).toHaveTextContent('9.3 GB')
    expect(estimate).toHaveTextContent('Approximate: an FP16 KV cache for 32K tokens.')
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(expect.stringContaining('9.3 GB'))

    await user.click(screen.getByRole('button', { name: '8K' }))
    expect(value('KV cache')).toHaveTextContent('1.1 GB')
    expect(value('Total')).toHaveTextContent('6.0 GB')
    expect(estimate).toHaveTextContent('for 8K tokens')

    await user.clear(screen.getByLabelText('Context length'))
    await user.type(screen.getByLabelText('Context length'), '65536')
    expect(value('KV cache')).toHaveTextContent('9.0 GB')
    expect(value('Total')).toHaveTextContent('13.8 GB')
  })

  it('works out the size of each head when the model doesn’t give it', async () => {
    const { user } = await openTuner({
      // Like Llama 2 7B: no grouped-query attention, and no key or value size in the metadata.
      details: { layer_count: 32, head_count: 32, head_count_kv: 32, embedding_length: 4096, key_length: null, value_length: null },
    })
    await user.click(screen.getByRole('button', { name: '4K' }))
    // Heads of 4096 / 32 = 128: 32 × 32 × 256 × 4096 × 2 bytes = 2 GB, 2.1 billion bytes.
    const estimate = screen.getByRole('group', { name: 'Estimated memory' })
    expect(within(estimate).getByText('KV cache').nextSibling).toHaveTextContent('2.0 GB')
    expect(within(estimate).getByText('Total').nextSibling).toHaveTextContent('6.8 GB')
  })

  it('says nothing when the model’s metadata doesn’t tell enough', async () => {
    const { user } = await openTuner({ details: { layer_count: null, head_count_kv: null } })
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(screen.queryByRole('group', { name: 'Estimated memory' })).not.toBeInTheDocument()
    expect(screen.queryByText(en['estimate.pick'])).not.toBeInTheDocument()
    expect(screen.queryByText(/layers in total/)).not.toBeInTheDocument()
  })

  it('keeps the estimate in expert mode', async () => {
    const { user } = await openTuner({ expert: true })
    expect(screen.queryByText(en['estimate.pick'])).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(screen.getByRole('group', { name: 'Estimated memory' })).toHaveTextContent('9.3 GB')
    expect(screen.getByText('of 36 layers in total')).toBeInTheDocument()
  })

  it('in Spanish', async () => {
    const { user } = await openTuner({ locale: 'es' })
    expect(screen.getByText('de 36 capas en total')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '32K' }))
    const estimate = screen.getByRole('group', { name: 'Memoria estimada' })
    expect(estimate).toHaveTextContent('Modelo en disco4,8 GB')
    expect(estimate).toHaveTextContent('Caché KV4,5 GB')
    expect(estimate).toHaveTextContent('Total9,3 GB')
    expect(estimate).toHaveTextContent('Estimación orientativa: caché KV en FP16 para 32K tokens.')
  })
})

describe('the estimate against the server’s memory', () => {
  const estimate = () => screen.getByRole('group', { name: 'Estimated memory' })
  // The model is 4.8 GB: with an 8K context it takes 6.0 GB, with 32K 9.3 GB, with 128K 22.8 GB.
  const FITS = 'Fits in the 12 GB of VRAM on GPU Server.'
  const SPILLS = 'More than the 8 GB of VRAM on GPU Server: Ollama will move layers to system RAM, which is slower.'
  const TOO_BIG = 'More than all the memory set for GPU Server (9 GB): it probably can’t be loaded.'

  it.each([
    ['guided', false],
    ['expert', true],
  ])('says when the context fits in the VRAM, in %s mode', async (_, expert) => {
    const { user } = await openTuner({ expert, memory: { vram_gb: 12, ram_gb: 32 } })
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(estimate()).toHaveTextContent(FITS)
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(expect.stringContaining(FITS))
  })

  it.each([
    ['guided', false],
    ['expert', true],
  ])('warns when it takes more than the VRAM, in %s mode', async (_, expert) => {
    const { user } = await openTuner({ expert, memory: { vram_gb: 8, ram_gb: 32 } })
    await user.click(screen.getByRole('button', { name: '8K' }))
    expect(estimate()).toHaveTextContent('Fits in the 8 GB of VRAM on GPU Server.')

    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(estimate()).toHaveTextContent(SPILLS)
    expect(estimate()).not.toHaveTextContent('Fits in')
  })

  it.each([
    ['guided', false],
    ['expert', true],
  ])('warns harder when not even VRAM and RAM together hold it, in %s mode', async (_, expert) => {
    const { user } = await openTuner({ expert, memory: { vram_gb: 8, ram_gb: 1 } })
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(estimate()).toHaveTextContent(TOO_BIG)
    expect(estimate()).not.toHaveTextContent(SPILLS)
    expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(expect.stringContaining(TOO_BIG))
  })

  it('takes more than the VRAM as a caution when the RAM isn’t set', async () => {
    const { user } = await openTuner({ memory: { vram_gb: 8 } })
    await user.click(screen.getByRole('button', { name: '128K' }))
    expect(estimate()).toHaveTextContent(SPILLS)
  })

  it('compares with the RAM when only that is set', async () => {
    const { user } = await openTuner({ memory: { ram_gb: 16 } })
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(estimate()).toHaveTextContent('Fits in the 16 GB of RAM set for GPU Server.')

    await user.click(screen.getByRole('button', { name: '128K' }))
    expect(estimate()).toHaveTextContent('More than all the memory set for GPU Server (16 GB): it probably can’t be loaded.')
  })

  it('compares in the GB it shows, binary like the card’s own', async () => {
    // 10.0 GB in decimal units, past a 9.5 GB card; in its own GB, 9.3 and inside it.
    const { user } = await openTuner({ memory: { vram_gb: 9.5 } })
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(within(estimate()).getByText('Total').nextSibling).toHaveTextContent('9.3 GB')
    expect(estimate()).toHaveTextContent('Fits in the 9.5 GB of VRAM on GPU Server.')
  })

  it('says nothing about it while the server’s memory isn’t set', async () => {
    const { user } = await openTuner()
    await user.click(screen.getByRole('button', { name: '128K' }))
    expect(estimate()).not.toHaveTextContent('Fits in')
    expect(estimate()).not.toHaveTextContent('More than')
  })

  describe('with 0 GPU layers, where the model runs from RAM alone', () => {
    const gpuLayers = () => screen.getByLabelText(en['param.num_gpu'])
    const TOO_BIG_RAM =
      'More than the 16 GB of RAM set for GPU Server, the only memory it uses with 0 GPU layers: it probably can’t be loaded.'

    it('compares with the RAM, though the VRAM would hold it', async () => {
      const { user } = await openTuner({ memory: { vram_gb: 24, ram_gb: 16 } })
      await user.click(screen.getByRole('button', { name: '32K' }))
      expect(estimate()).toHaveTextContent('Fits in the 24 GB of VRAM on GPU Server.')

      await user.type(gpuLayers(), '0')
      expect(estimate()).toHaveTextContent('Fits in the 16 GB of RAM set for GPU Server.')
      expect(estimate()).not.toHaveTextContent('VRAM')
    })

    it('warns when the RAM can’t hold it, though VRAM and RAM together could', async () => {
      const { user } = await openTuner({ memory: { vram_gb: 24, ram_gb: 16 } })
      await user.type(gpuLayers(), '0')
      await user.click(screen.getByRole('button', { name: '128K' }))
      expect(estimate()).toHaveTextContent(TOO_BIG_RAM)
      expect(estimate()).not.toHaveTextContent('Ollama will move layers')
      expect(screen.getByLabelText('Context length')).toHaveAccessibleDescription(expect.stringContaining(TOO_BIG_RAM))

      // Back to automatic: its 22.8 GB fit in the VRAM.
      await user.clear(gpuLayers())
      expect(estimate()).toHaveTextContent('Fits in the 24 GB of VRAM on GPU Server.')
    })

    it('says nothing without the server’s RAM: not that it fits in the VRAM, nor that it spills', async () => {
      const { user } = await openTuner({ memory: { vram_gb: 8 } })
      await user.type(gpuLayers(), '0')
      await user.click(screen.getByRole('button', { name: '8K' }))
      expect(estimate()).not.toHaveTextContent('Fits in')
      await user.click(screen.getByRole('button', { name: '128K' }))
      expect(estimate()).not.toHaveTextContent('More than')
    })

    it('in Spanish', async () => {
      const { user } = await openTuner({ locale: 'es', memory: { vram_gb: 24, ram_gb: 16 } })
      await user.type(screen.getByLabelText(es['param.num_gpu']), '0')
      await user.click(screen.getByRole('button', { name: '128K' }))
      expect(screen.getByRole('group', { name: 'Memoria estimada' })).toHaveTextContent(
        'Supera los 16 GB de RAM configurados para GPU Server, la única memoria que usa con 0 capas en GPU: probablemente no podrá cargarse.',
      )
    })
  })

  it('in Spanish', async () => {
    const { user } = await openTuner({ locale: 'es', memory: { vram_gb: 7.5, ram_gb: 32 } })
    const estimate = () => screen.getByRole('group', { name: 'Memoria estimada' })
    await user.click(screen.getByRole('button', { name: '8K' }))
    expect(estimate()).toHaveTextContent('Cabe en los 7,5 GB de VRAM de GPU Server.')
    await user.click(screen.getByRole('button', { name: '32K' }))
    expect(estimate()).toHaveTextContent(
      'Supera los 7,5 GB de VRAM de GPU Server: Ollama moverá capas a la RAM del sistema, que es más lenta.',
    )
  })
})
