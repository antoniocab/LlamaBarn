import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelDetails } from '../lib/api'
import { ExpertModeProvider } from '../lib/expertMode'
import { I18nProvider } from '../lib/i18n'
import en from '../locales/en.json'
import es from '../locales/es.json'
import { fakeBackend } from '../test/backend'
import { gpu, localModel, modelDetails } from '../test/data'
import { ModelTunerDrawer } from './ModelTunerDrawer'

const MODELFILE = modelDetails('qwen3:8b').modelfile as string
const TEMPLATE = modelDetails('qwen3:8b').template as string

interface TunerOptions {
  details?: Partial<ModelDetails>
  locale?: 'en' | 'es'
  expert?: boolean
}

async function openTuner({ details = {}, locale = 'en', expert = false }: TunerOptions = {}) {
  const backend = fakeBackend([gpu])
  backend.server(gpu.id, { details: { 'qwen3:8b': modelDetails('qwen3:8b', details) } })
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
          onSaved={vi.fn()}
        />
      </ExpertModeProvider>
    </I18nProvider>,
  )
  const strings = locale === 'es' ? es : en
  const toggle = await screen.findByRole('button', { name: strings['tuner.inspect'] })
  return { backend, toggle, user }
}

/** The text shown in a block, exactly as it is. */
const code = (name: string) => screen.getByRole('region', { name }).querySelector('pre')

afterEach(() => {
  // jsdom has no execCommand: a test that adds one takes it away again.
  Reflect.deleteProperty(document, 'execCommand')
})

describe('the Modelfile and template', () => {
  it('are closed at first, and show as they are once opened', async () => {
    const { toggle, user } = await openTuner()
    expect(screen.getByRole('heading', { level: 2, name: 'Modelfile & Template' })).toContainElement(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Modelfile' })).not.toBeInTheDocument()
    expect(screen.queryByText(/FROM \/root/)).not.toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).toBeVisible()
    expect(screen.getByText(en['tuner.inspect_help'])).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Modelfile' })).toBeInTheDocument()
    expect(code('Modelfile')?.textContent).toBe(MODELFILE)
    expect(code('Modelfile')).toHaveClass('font-mono')
    expect(code('Template')?.textContent).toBe(TEMPLATE)
    // Long text scrolls inside its box, which the keyboard can reach.
    expect(screen.getByRole('region', { name: 'Modelfile' })).toHaveAttribute('tabindex', '0')

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Modelfile' })).not.toBeInTheDocument()
  })

  it('are copied, each with its own button, which says so', async () => {
    const { toggle, user } = await openTuner()
    await user.click(toggle)
    const copyModelfile = screen.getByRole('button', { name: 'Copy Modelfile' })
    expect(copyModelfile).toHaveTextContent('Copy')
    await user.click(copyModelfile)
    expect(await navigator.clipboard.readText()).toBe(MODELFILE)
    const modelfileBlock = screen.getByRole('heading', { level: 3, name: 'Modelfile' }).parentElement as HTMLElement
    await waitFor(() => expect(within(modelfileBlock).getByRole('status')).toHaveTextContent('Copied'))
    // The button keeps its name, and can copy again.
    expect(copyModelfile).toHaveAccessibleName('Copy Modelfile')
    expect(copyModelfile).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Copy template' }))
    expect(await navigator.clipboard.readText()).toBe(TEMPLATE)
    const templateBlock = screen.getByRole('heading', { level: 3, name: 'Template' }).parentElement as HTMLElement
    await waitFor(() => expect(within(templateBlock).getByRole('status')).toHaveTextContent('Copied'))
  })

  it('are copied the older way where the Clipboard API is missing, as over plain HTTP', async () => {
    const { toggle, user } = await openTuner()
    await user.click(toggle)
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined as unknown as Clipboard)
    let copied: string | null = null
    const execCommand = vi.fn((command: string) => {
      const field = document.activeElement?.closest('dialog')?.querySelector('textarea[readonly]')
      copied = command === 'copy' && field instanceof HTMLTextAreaElement ? field.value : null
      return copied !== null
    })
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })

    const button = screen.getByRole('button', { name: 'Copy Modelfile' })
    await user.click(button)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copied).toBe(MODELFILE)
    await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument())
    // The field used for it is gone, and the keyboard is back on the button.
    expect(document.querySelector('textarea[readonly]')).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  it('are selected to copy by hand when copying fails', async () => {
    const { toggle, user } = await openTuner()
    await user.click(toggle)
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
    await user.click(screen.getByRole('button', { name: 'Copy Modelfile' }))

    expect(await screen.findByText(en['tuner.copy_failed'])).toHaveAttribute('role', 'status')
    expect(window.getSelection()?.toString()).toBe(MODELFILE)
  })

  it('say when Ollama has none', async () => {
    const { toggle, user } = await openTuner({ details: { modelfile: null, template: null } })
    await user.click(toggle)
    expect(screen.getByText('Ollama sent no Modelfile for this model.')).toBeInTheDocument()
    expect(screen.getByText('This model has no template.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Copy/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Modelfile' })).not.toBeInTheDocument()
  })

  it('leave the explanation out in expert mode', async () => {
    const { toggle, user } = await openTuner({ expert: true })
    await user.click(toggle)
    expect(screen.queryByText(en['tuner.inspect_help'])).not.toBeInTheDocument()
    expect(code('Modelfile')?.textContent).toBe(MODELFILE)
  })

  it('in Spanish', async () => {
    const { toggle, user } = await openTuner({ locale: 'es' })
    expect(toggle).toHaveTextContent('Modelfile y plantilla')
    await user.click(toggle)
    expect(screen.getByText(es['tuner.inspect_help'])).toBeInTheDocument()
    expect(code('Plantilla')?.textContent).toBe(TEMPLATE)
    await user.click(screen.getByRole('button', { name: 'Copiar el Modelfile' }))
    expect(await screen.findByText('Copiado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar la plantilla' })).toHaveTextContent('Copiar')
  })
})
