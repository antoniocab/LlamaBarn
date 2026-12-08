import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ModelDetails, SavedPreset } from '../lib/api'
import { ExpertModeProvider } from '../lib/expertMode'
import { I18nProvider } from '../lib/i18n'
import en from '../locales/en.json'
import es from '../locales/es.json'
import { fakeBackend, reply, type FakeBackend } from '../test/backend'
import { gpu, localModel, modelDetails } from '../test/data'
import { ModelTunerDrawer } from './ModelTunerDrawer'

const terse: SavedPreset = {
  id: 'preset-terse',
  name: 'Terse coder',
  description: 'Short answers, long files',
  parameters: { num_ctx: 65536, temperature: 0.1 },
  system: 'Answer with code only.',
}
const deterministic: SavedPreset = {
  id: 'preset-deterministic',
  name: 'Deterministic',
  description: null,
  parameters: { temperature: 0, top_k: 1 },
  system: null,
}
const spanish: SavedPreset = {
  id: 'preset-spanish',
  name: 'In Spanish',
  description: null,
  parameters: {},
  system: 'Responde siempre en español.',
}
const warm: SavedPreset = {
  id: 'preset-warm',
  name: 'Warm',
  description: null,
  parameters: { temperature: 1.1 },
  system: 'Be friendly.',
}

interface TunerOptions {
  details?: Partial<ModelDetails>
  /** Saved in LlamaBarn before the tuner opens. */
  presets?: SavedPreset[]
  locale?: 'en' | 'es'
  expert?: boolean
  /** Changes to the API before the tuner opens. */
  prepare?: (backend: FakeBackend) => void
}

async function openTuner({ details = {}, presets = [], locale = 'en', expert = false, prepare }: TunerOptions = {}) {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, { details: { 'qwen3:8b': modelDetails('qwen3:8b', details) } })
  backend.presets.push(...presets.map((preset) => ({ ...preset })))
  prepare?.(backend)
  const onSaved = vi.fn()
  const user = userEvent.setup()
  render(
    <I18nProvider locale={locale}>
      <ExpertModeProvider expert={expert}>
        <ModelTunerDrawer
          connection={gpu}
          target={{ model: localModel('qwen3:8b'), session: 1 }}
          open
          existing={[localModel('qwen3:8b')]}
          loaded={new Set()}
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </ExpertModeProvider>
    </I18nProvider>,
  )
  const strings = locale === 'es' ? es : en
  const dialog = screen.getByRole('dialog')
  await within(dialog).findByLabelText(strings['param.num_ctx'])
  // The saved presets come in their own request.
  if (presets.length > 0) await within(dialog).findByRole('button', { name: new RegExp(`^${presets[0].name}`) })
  return { backend, dialog, onSaved, user }
}

/** The presets: built-in, saved, and the form to save one. */
const presets = (name = 'Presets') => screen.getByRole('group', { name })
const card = (name: string) => within(presets()).getByRole('button', { name: new RegExp(`^${name}`) })
const presetBody = (backend: FakeBackend) => backend.calls.find((call) => call.path === '/api/presets' && call.method === 'POST')?.body

describe('saved presets', () => {
  it('are listed after the built-in ones, which can’t be deleted', async () => {
    await openTuner({ presets: [terse, deterministic, spanish, warm] })
    const buttons = within(presets())
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.querySelector('span')?.textContent ?? button.textContent)
    expect(buttons).toEqual([
      'Coding',
      'Reasoning',
      'Compact / Fast',
      'Terse coder',
      'Delete the preset Terse coder',
      'Deterministic',
      'Delete the preset Deterministic',
      'In Spanish',
      'Delete the preset In Spanish',
      'Warm',
      'Delete the preset Warm',
      'Save as preset',
    ])
    // A description, or else what the preset sets.
    expect(card('Terse coder')).toHaveTextContent('Short answers, long files')
    expect(card('Deterministic')).toHaveTextContent('2 settings')
    expect(card('In Spanish')).toHaveTextContent('A system prompt')
    expect(card('Warm')).toHaveTextContent('1 setting and a system prompt')
    expect(within(presets()).queryByRole('button', { name: /^Delete the preset Coding/ })).not.toBeInTheDocument()
  })

  it('apply their settings and system prompt; one without a prompt leaves it alone', async () => {
    const { backend, onSaved, user } = await openTuner({ presets: [terse, deterministic] })
    const prompt = screen.getByRole('textbox', { name: 'System prompt' })
    await user.click(card('Terse coder'))
    expect(card('Terse coder')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '64K' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('textbox', { name: 'Temperature' })).toHaveValue('0.1')
    expect(prompt).toHaveValue('Answer with code only.')

    await user.click(card('Deterministic'))
    expect(card('Deterministic')).toHaveAttribute('aria-pressed', 'true')
    expect(card('Terse coder')).toHaveAttribute('aria-pressed', 'false')
    expect(prompt).toHaveValue('Answer with code only.')

    await user.click(screen.getByRole('button', { name: 'Save variant' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(backend.calls.find((call) => call.path === '/api/models/tune')?.body).toEqual({
      model: 'qwen3:8b',
      name: 'qwen3:8b-64k',
      parameters: { num_ctx: 65536, temperature: 0, top_p: 0.95, top_k: 1 },
      system: 'Answer with code only.',
    })
  })

  it('are saved from the settings and system prompt of the tuner', async () => {
    const { backend, user } = await openTuner()
    await user.click(screen.getByRole('button', { name: '32K' }))
    await user.type(screen.getByRole('textbox', { name: 'System prompt' }), 'Be brief.')
    await user.click(screen.getByRole('button', { name: 'Save as preset' }))

    const form = screen.getByRole('group', { name: 'New preset' })
    expect(form).toHaveAccessibleDescription(en['tuner.preset_help'])
    const name = within(form).getByLabelText('Name')
    await waitFor(() => expect(name).toHaveFocus())
    await user.type(name, '  Long   context ')
    await user.type(within(form).getByLabelText(/^Description/), 'For big repos')
    // Enter saves the preset, not the variant.
    await user.type(name, '{Enter}')

    await waitFor(() => expect(card('Long context')).toBeInTheDocument())
    expect(presetBody(backend)).toEqual({
      name: 'Long context',
      description: 'For big repos',
      parameters: { num_ctx: 32768, temperature: 0.6, top_p: 0.95 },
      system: 'Be brief.',
    })
    expect(backend.count('POST', '/api/models/tune')).toBe(0)
    expect(card('Long context')).toHaveTextContent('For big repos')
    expect(card('Long context')).toHaveAttribute('aria-pressed', 'true')
    expect(within(presets()).getByRole('status')).toHaveTextContent('Saved the preset “Long context”.')
    expect(screen.queryByRole('group', { name: 'New preset' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save as preset' })).toHaveFocus()
    expect(backend.presets.map((preset) => preset.name)).toEqual(['Long context'])
  })

  it('need a name of their own, built-in ones included, before anything is sent', async () => {
    const { backend, user } = await openTuner({ presets: [terse] })
    await user.click(screen.getByRole('button', { name: 'Save as preset' }))
    const form = screen.getByRole('group', { name: 'New preset' })
    const name = within(form).getByLabelText('Name')
    await user.click(within(form).getByRole('button', { name: 'Save preset' }))
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription('Give the preset a name.')
    expect(name).toHaveFocus()

    await user.type(name, 'coding')
    await user.click(within(form).getByRole('button', { name: 'Save preset' }))
    expect(name).toHaveAccessibleDescription('There’s already a preset named “Coding”.')

    await user.clear(name)
    await user.type(name, 'TERSE  CODER')
    await user.click(within(form).getByRole('button', { name: 'Save preset' }))
    expect(name).toHaveAccessibleDescription('There’s already a preset named “Terse coder”.')
    expect(backend.count('POST', '/api/presets')).toBe(0)

    // Cancel closes the form, and puts the keyboard back on its button.
    await user.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('group', { name: 'New preset' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save as preset' })).toHaveFocus()
  })

  it('show the API’s answer about a name saved elsewhere in the meantime', async () => {
    const { backend, user } = await openTuner()
    backend.presets.push({ ...terse, id: 'preset-elsewhere', name: 'Night owl' })
    await user.click(screen.getByRole('button', { name: 'Save as preset' }))
    const name = within(screen.getByRole('group', { name: 'New preset' })).getByLabelText('Name')
    await user.type(name, 'night owl{Enter}')

    await waitFor(() => expect(name).toHaveAccessibleDescription('There’s already a preset named “Night owl”.'))
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveFocus()
    expect(backend.count('POST', '/api/presets')).toBe(1)
  })

  it('need a setting or a system prompt', async () => {
    const { backend, user } = await openTuner({ details: { parameters: {} } })
    await user.click(screen.getByRole('button', { name: 'Save as preset' }))
    const form = screen.getByRole('group', { name: 'New preset' })
    await user.type(within(form).getByLabelText('Name'), 'Nothing')
    await user.click(within(form).getByRole('button', { name: 'Save preset' }))
    expect(within(form).getByRole('alert')).toHaveTextContent(en['problem.preset_empty'])
    expect(backend.count('POST', '/api/presets')).toBe(0)

    await user.type(screen.getByRole('textbox', { name: 'System prompt' }), 'Be brief.')
    await user.click(within(form).getByRole('button', { name: 'Save preset' }))
    await waitFor(() => expect(card('Nothing')).toHaveTextContent('A system prompt'))
    expect(presetBody(backend)).toEqual({ name: 'Nothing', description: null, parameters: {}, system: 'Be brief.' })
  })

  it('are deleted after asking, and kept on Cancel', async () => {
    const { backend, user } = await openTuner({ presets: [terse, deterministic] })
    await user.click(within(presets()).getByRole('button', { name: 'Delete the preset Terse coder' }))
    const question = within(presets()).getByRole('group', { name: 'Delete “Terse coder”?' })
    await waitFor(() => expect(within(question).getByRole('button', { name: 'Cancel' })).toHaveFocus())
    await user.click(within(question).getByRole('button', { name: 'Cancel' }))
    const trash = within(presets()).getByRole('button', { name: 'Delete the preset Terse coder' })
    await waitFor(() => expect(trash).toHaveFocus())
    expect(card('Terse coder')).toBeInTheDocument()
    expect(backend.count('DELETE', `/api/presets/${terse.id}`)).toBe(0)

    await user.click(trash)
    await user.click(
      within(within(presets()).getByRole('group', { name: 'Delete “Terse coder”?' })).getByRole('button', {
        name: 'Delete',
      }),
    )
    await waitFor(() => expect(within(presets()).queryByRole('button', { name: /^Terse coder/ })).not.toBeInTheDocument())
    expect(backend.count('DELETE', `/api/presets/${terse.id}`)).toBe(1)
    expect(backend.presets.map((preset) => preset.name)).toEqual(['Deterministic'])
    expect(within(presets()).getByRole('status')).toHaveTextContent('Deleted the preset “Terse coder”.')
    expect(screen.getByRole('button', { name: 'Save as preset' })).toHaveFocus()
  })

  it('say why one can’t be deleted, and drop one deleted elsewhere', async () => {
    const { backend, user } = await openTuner({ presets: [terse, deterministic] })
    backend.on('DELETE', `/api/presets/${terse.id}`, () => reply(500, { detail: 'Disk full' }))
    await user.click(within(presets()).getByRole('button', { name: 'Delete the preset Terse coder' }))
    const question = within(presets()).getByRole('group', { name: 'Delete “Terse coder”?' })
    await user.click(within(question).getByRole('button', { name: 'Delete' }))
    expect(await within(question).findByRole('alert')).toHaveTextContent('Couldn’t delete the preset: Disk full')
    expect(within(question).getByRole('button', { name: 'Delete' })).toBeEnabled()

    // Gone from presets.json already: it goes from the list all the same.
    backend.presets.splice(
      backend.presets.findIndex((preset) => preset.id === deterministic.id),
      1,
    )
    await user.click(within(presets()).getByRole('button', { name: 'Delete the preset Deterministic' }))
    await user.click(
      within(within(presets()).getByRole('group', { name: 'Delete “Deterministic”?' })).getByRole('button', {
        name: 'Delete',
      }),
    )
    await waitFor(() =>
      expect(within(presets()).queryByRole('button', { name: /^Deterministic/ })).not.toBeInTheDocument(),
    )
    expect(within(presets()).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('say so when they can’t be read, and the built-in ones still work', async () => {
    const { user } = await openTuner({
      prepare: (backend) => backend.on('GET', '/api/presets', () => reply(500, { detail: 'Permission denied' })),
    })
    expect(await within(presets()).findByText('Couldn’t read your presets: Permission denied')).toBeInTheDocument()
    await user.click(card('Compact / Fast'))
    expect(screen.getByRole('button', { name: '8K' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('leave the explanation out in expert mode', async () => {
    const { user } = await openTuner({ expert: true })
    await user.click(screen.getByRole('button', { name: 'Save as preset' }))
    const form = screen.getByRole('group', { name: 'New preset' })
    expect(form).not.toHaveAccessibleDescription()
    expect(screen.queryByText(en['tuner.preset_help'])).not.toBeInTheDocument()
  })

  it('in Spanish', async () => {
    const { user } = await openTuner({ locale: 'es', presets: [deterministic] })
    expect(within(presets('Perfiles')).getByRole('button', { name: /^Programación/ })).toBeInTheDocument()
    expect(within(presets('Perfiles')).getByRole('button', { name: /^Deterministic/ })).toHaveTextContent('2 ajustes')
    expect(
      within(presets('Perfiles')).getByRole('button', { name: 'Eliminar el perfil Deterministic' }),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Guardar como perfil' }))
    const form = screen.getByRole('group', { name: 'Nuevo perfil' })
    expect(form).toHaveAccessibleDescription(es['tuner.preset_help'])
    await user.click(within(form).getByRole('button', { name: 'Guardar perfil' }))
    expect(within(form).getByLabelText('Nombre')).toHaveAccessibleDescription('Ponle un nombre al perfil.')
  })
})
