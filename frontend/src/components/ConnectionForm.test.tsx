import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError, type Connection, type ConnectionInput } from '../lib/api'
import { ExpertModeProvider } from '../lib/expertMode'
import { I18nProvider } from '../lib/i18n'
import en from '../locales/en.json'
import { fakeBackend } from '../test/backend'
import { connection, gpu, laptop } from '../test/data'
import { ConnectionForm } from './ConnectionForm'

function setup(
  props: Partial<ComponentProps<typeof ConnectionForm>> = {},
  { expert = false, locale = 'en' }: { expert?: boolean; locale?: 'en' | 'es' } = {},
) {
  const save = vi.fn(async (input: ConnectionInput): Promise<Connection> => ({ id: 'new', ...input }))
  const onSaved = vi.fn()
  const user = userEvent.setup()
  render(
    <I18nProvider locale={locale}>
      <ExpertModeProvider expert={expert}>
        <ConnectionForm
          connections={[gpu]}
          submitLabel="Save"
          busyLabel="Saving…"
          save={save}
          onSaved={onSaved}
          {...props}
        />
      </ExpertModeProvider>
    </I18nProvider>,
  )
  return { user, save, onSaved }
}

const nameField = () => screen.getByLabelText('Name')
const urlField = () => screen.getByLabelText('Ollama URL')
const saveButton = () => screen.getByRole('button', { name: 'Save' })

describe('inline errors', () => {
  it('appear when an edited field is left, and go as soon as it is fixed', async () => {
    const { user } = setup()
    await user.type(nameField(), 'gpu server')
    expect(nameField()).toHaveAttribute('aria-invalid', 'false')

    await user.tab()
    expect(nameField()).toHaveAttribute('aria-invalid', 'true')
    expect(nameField()).toHaveAccessibleDescription(/Error: There’s already a server named “GPU Server”\./)

    await user.type(nameField(), ' 2')
    expect(nameField()).toHaveAttribute('aria-invalid', 'false')
    expect(nameField()).not.toHaveAccessibleDescription(/Error/)
    expect(screen.queryByText(/already a server named/)).not.toBeInTheDocument()
  })

  it('leave fields alone that were only passed through', async () => {
    const { user } = setup()
    await user.click(nameField())
    await user.tab()
    await user.tab()
    expect(screen.getAllByRole('textbox').filter((field) => field.getAttribute('aria-invalid') === 'true')).toEqual([])
  })

  it('are announced once, a moment after leaving the field', async () => {
    const { user } = setup()
    await user.type(urlField(), '192.168.1.60')
    await user.tab()
    await waitFor(() =>
      expect(screen.getByText(/^Ollama URL: Start the URL with http:\/\/ or https:\/\//)).toHaveAttribute(
        'aria-live',
        'polite',
      ),
    )
  })
})

describe('saving', () => {
  it('with problems: marks each field, moves focus to the first one and sends nothing', async () => {
    const { user, save } = setup()
    await user.click(saveButton())
    expect(nameField()).toHaveAttribute('aria-invalid', 'true')
    expect(urlField()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Give the server a name.')).toBeInTheDocument()
    expect(screen.getByText('Enter the URL of the Ollama server.')).toBeInTheDocument()
    expect(nameField()).toHaveFocus()
    expect(saveButton()).toBeEnabled()
    expect(save).not.toHaveBeenCalled()

    await user.type(nameField(), 'Laptop')
    await user.click(saveButton())
    expect(urlField()).toHaveFocus()
    expect(save).not.toHaveBeenCalled()
  })

  it('refuses a server that is already saved, however its URL is typed', async () => {
    const { user, save } = setup()
    await user.type(nameField(), 'Workstation')
    await user.type(urlField(), 'HTTP://192.168.1.50:11434/')
    await user.click(saveButton())
    expect(screen.getByText('This server is already added as “GPU Server”.')).toBeInTheDocument()
    expect(urlField()).toHaveFocus()
    expect(save).not.toHaveBeenCalled()
  })

  it('sends trimmed values, the color and empty optional fields as null', async () => {
    const { user, save, onSaved } = setup()
    await user.type(nameField(), '  Work   station ')
    await user.type(urlField(), ' http://192.168.1.70:11434 ')
    await user.click(screen.getByRole('radio', { name: 'Violet' }))
    await user.click(saveButton())
    const input = {
      name: 'Work station',
      url: 'http://192.168.1.70:11434',
      color: 'violet',
      chat_url: null,
      mac_address: null,
      wol_broadcast: null,
      vram_gb: null,
      ram_gb: null,
    }
    expect(save).toHaveBeenCalledExactlyOnceWith(input)
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 'new', ...input }))
  })

  it('suggests a color no other server has', () => {
    setup({ connections: [gpu, laptop] })
    expect(screen.getByRole('radio', { name: 'Amber' })).toBeChecked()
  })

  it('opens the Wake-on-LAN section to show a problem in it', async () => {
    const { user, save } = setup()
    await user.type(nameField(), 'Workstation')
    await user.type(urlField(), 'http://192.168.1.70:11434')
    const summary = screen.getByText('Wake-on-LAN')
    await user.click(summary)
    await user.type(screen.getByLabelText('MAC address'), 'AA:BB:CC')
    await user.click(summary)
    expect(summary.closest('details')).not.toHaveAttribute('open')

    await user.click(saveButton())
    expect(summary.closest('details')).toHaveAttribute('open')
    expect(screen.getByLabelText('MAC address')).toHaveFocus()
    expect(screen.getByLabelText('MAC address')).toHaveAccessibleDescription(/Use six pairs of hex digits/)
    expect(save).not.toHaveBeenCalled()
  })

  it('sends the Wake-on-LAN details', async () => {
    const { user, save } = setup()
    await user.type(nameField(), 'Workstation')
    await user.type(urlField(), 'http://192.168.1.70:11434')
    await user.click(screen.getByText('Wake-on-LAN'))
    await user.type(screen.getByLabelText('MAC address'), 'aa-bb-cc-dd-ee-ff')
    await user.type(screen.getByLabelText(/Broadcast address/), '192.168.1.255')
    await user.click(saveButton())
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ mac_address: 'aa-bb-cc-dd-ee-ff', wol_broadcast: '192.168.1.255' }),
    )
  })

  it('shows the API’s objection on the field it is about', async () => {
    const message = 'This server is already added as “Workstation”.'
    const save = vi.fn().mockRejectedValue(new ApiError(409, message, { url: message }))
    const { user, onSaved } = setup({ save })
    await user.type(nameField(), 'Laptop')
    await user.type(urlField(), 'http://192.168.1.60:11434')
    await user.click(saveButton())
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(urlField()).toHaveAttribute('aria-invalid', 'true')
    expect(urlField()).toHaveFocus()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('shows any other failure above the buttons', async () => {
    const save = vi.fn().mockRejectedValue(new ApiError(500, 'Couldn’t save the server list: Permission denied'))
    const { user } = setup({ save })
    await user.type(nameField(), 'Laptop')
    await user.type(urlField(), 'http://192.168.1.60:11434')
    await user.click(saveButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save the server list: Permission denied')
  })
})

describe('editing', () => {
  it('lets a server keep its own name and URL', async () => {
    const { user, save } = setup({ connections: [gpu, laptop], editing: gpu })
    await user.clear(nameField())
    await user.type(nameField(), 'gpu server')
    await user.click(saveButton())
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'gpu server', url: gpu.url }))
  })

  it('refuses the name of another saved server', async () => {
    const { user, save } = setup({ connections: [gpu, laptop], editing: laptop })
    await user.clear(nameField())
    await user.type(nameField(), 'GPU SERVER')
    await user.click(saveButton())
    expect(screen.getByText('There’s already a server named “GPU Server”.')).toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('memory', () => {
  const vramField = () => screen.getByLabelText('VRAM (GB)')
  const ramField = () => screen.getByLabelText('RAM (GB)')

  it('sends the VRAM and RAM as numbers of GB, typed with a point or a comma', async () => {
    const { user, save } = setup()
    expect(screen.getByRole('group', { name: 'Memory (optional)' })).toContainElement(vramField())
    await user.type(nameField(), 'Workstation')
    await user.type(urlField(), 'http://192.168.1.70:11434')
    await user.type(vramField(), '24')
    await user.type(ramField(), '63,5')
    await user.click(saveButton())
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ vram_gb: 24, ram_gb: 63.5 }))
  })

  it('says what they are for, in guided mode, and to fill in one with unified memory', () => {
    setup()
    expect(vramField()).toHaveAccessibleDescription(en['form.hint.memory'])
    expect(ramField()).toHaveAccessibleDescription(en['form.hint.memory'])
    expect(en['form.hint.memory']).toMatch(
      /With unified memory \(Apple Silicon, APUs\), fill in only one of the two, so the same memory isn’t counted twice\.$/,
    )
  })

  it('points at a value that isn’t a number of GB, in expert mode too', async () => {
    const { user, save } = setup({}, { expert: true })
    expect(screen.queryByText(en['form.hint.memory'])).not.toBeInTheDocument()
    expect(vramField()).not.toHaveAccessibleDescription()
    await user.type(nameField(), 'Workstation')
    await user.type(urlField(), 'http://192.168.1.70:11434')
    await user.type(vramField(), '24 GB')
    await user.type(ramField(), '1,024')
    await user.click(saveButton())
    expect(vramField()).toHaveFocus()
    expect(vramField()).toHaveAttribute('aria-invalid', 'true')
    expect(vramField()).toHaveAccessibleDescription(
      'Error: Enter the VRAM in GB, a number from 0.1 to 4096 such as 24 or 7.5, or leave it empty.',
    )
    expect(ramField()).toHaveAccessibleDescription(/^Error: Enter the RAM in GB/)
    expect(save).not.toHaveBeenCalled()

    await user.clear(vramField())
    expect(vramField()).toHaveAttribute('aria-invalid', 'false')
  })

  it('shows what a server has with the language’s decimal sign, and can be emptied', async () => {
    const big = connection({ id: 'big', name: 'Big', url: 'http://192.168.1.80:11434', vram_gb: 24, ram_gb: 63.5 })
    const { user, save } = setup({ connections: [gpu, big], editing: big }, { locale: 'es' })
    expect(vramField()).toHaveValue('24')
    expect(ramField()).toHaveValue('63,5')
    expect(ramField()).toHaveAccessibleDescription(
      'Para comparar la memoria en uso con la que tiene esta máquina y avisar si una longitud de contexto no cabe. ' +
        'Con memoria unificada (Apple Silicon, APU), rellena solo uno de los dos, para no contar dos veces la misma memoria.',
    )
    await user.clear(vramField())
    await user.click(saveButton())
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ vram_gb: null, ram_gb: 63.5 }))
  })
})

describe('Test Connection', () => {
  const status = () => screen.getByRole('status')

  it('names the saved connection so the backend can test it with its stored credentials', async () => {
    const backend = fakeBackend()
    const { user } = setup({ editing: gpu })
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    expect(backend.calls[0].body).toEqual({ url: gpu.url, connection_id: gpu.id })
  })

  it('reports the Ollama version it found', async () => {
    const backend = fakeBackend()
    const { user } = setup()
    await user.type(urlField(), ' http://192.168.1.70:11434 ')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    await waitFor(() => expect(status()).toHaveTextContent('Connected to Ollama 0.13.2 at 192.168.1.70:11434'))
    expect(backend.calls).toEqual([
      { method: 'POST', path: '/api/connections/test', query: {}, body: { url: 'http://192.168.1.70:11434' } },
    ])
  })

  it('explains why a server did not answer', async () => {
    const backend = fakeBackend()
    backend.on('POST', '/api/connections/test', () => ({
      ok: false,
      url: 'http://192.168.1.70:11434',
      version: null,
      error: 'Connection refused by 192.168.1.70:11434.',
      hint: "Ollama isn't listening there. Start it, and if it runs on another machine set OLLAMA_HOST=0.0.0.0 there.",
    }))
    const { user } = setup()
    await user.type(urlField(), 'http://192.168.1.70:11434')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    await waitFor(() => expect(status()).toHaveTextContent('Connection refused by 192.168.1.70:11434.'))
    expect(status()).toHaveTextContent('set OLLAMA_HOST=0.0.0.0')
  })

  it('checks the URL before asking the server', async () => {
    const backend = fakeBackend()
    const { user } = setup()
    await user.type(urlField(), '192.168.1.70:11434')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    expect(urlField()).toHaveAccessibleDescription(/Start the URL with http:\/\/ or https:\/\//)
    expect(urlField()).toHaveFocus()
    expect(backend.calls).toEqual([])
  })

  it('forgets the result once the URL changes', async () => {
    fakeBackend()
    const { user } = setup()
    await user.type(urlField(), 'http://192.168.1.70:11434')
    await user.click(screen.getByRole('button', { name: 'Test Connection' }))
    await waitFor(() => expect(status()).toHaveTextContent('Connected'))
    await user.type(urlField(), '1')
    expect(status()).toBeEmptyDOMElement()
  })

  it('offers the Ollama on this machine when the URL is empty', async () => {
    const { user } = setup({ suggestedUrl: 'http://localhost:11434' })
    await user.click(screen.getByRole('button', { name: 'Use http://localhost:11434' }))
    expect(urlField()).toHaveValue('http://localhost:11434')
    expect(screen.queryByRole('button', { name: /^Use / })).not.toBeInTheDocument()
  })
})
