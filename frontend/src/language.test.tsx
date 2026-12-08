import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCALE_KEY } from './lib/i18n'
import { fakeBackend, reply } from './test/backend'
import { gpu, localModel } from './test/data'
import { renderApp } from './test/render'

function browserLanguages(languages: string[]) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(languages[0] ?? '')
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the language', () => {
  it('follows the browser’s', async () => {
    browserLanguages(['es-MX', 'en'])
    fakeBackend()
    renderApp()
    expect(await screen.findByRole('heading', { level: 1, name: 'Te damos la bienvenida a LlamaBarn' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar y continuar' })).toBeInTheDocument()
    expect(screen.getByLabelText('Nombre')).toHaveAccessibleDescription(
      'Cómo muestra LlamaBarn este servidor, por ejemplo GPU Server.',
    )
    expect(document.title).toBe('Bienvenida – LlamaBarn')
    expect(document.documentElement).toHaveAttribute('lang', 'es')
  })

  it('is English for a browser in a language there is no translation for', async () => {
    browserLanguages(['fr-FR', 'de'])
    fakeBackend()
    renderApp()
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome to LlamaBarn' })).toBeInTheDocument()
    expect(document.documentElement).toHaveAttribute('lang', 'en')
  })

  it('can be changed on the welcome screen, and is remembered', async () => {
    browserLanguages(['en-US'])
    fakeBackend()
    const { user, unmount } = renderApp()
    await screen.findByRole('heading', { level: 1, name: 'Welcome to LlamaBarn' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'Español')

    expect(screen.getByRole('heading', { level: 1, name: 'Te damos la bienvenida a LlamaBarn' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Idioma' })).toHaveValue('es')
    expect(document.title).toBe('Bienvenida – LlamaBarn')
    expect(document.documentElement).toHaveAttribute('lang', 'es')
    expect(localStorage.getItem(LOCALE_KEY)).toBe('es')

    // The next visit starts in Spanish, whatever the browser says.
    unmount()
    renderApp()
    expect(await screen.findByRole('heading', { level: 1, name: 'Te damos la bienvenida a LlamaBarn' })).toBeInTheDocument()
  })

  it('can be changed from the top bar of the dashboard', async () => {
    browserLanguages(['en-US'])
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { models: [localModel('qwen3:8b')] })
    const { user } = renderApp()
    expect(await screen.findByRole('heading', { name: 'Models' })).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'es')

    expect(screen.getByRole('heading', { name: 'Modelos' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'En memoria' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Configurar qwen3:8b' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Modo experto' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /cambiar de servidor$/ })).toBeInTheDocument()
    expect(document.title).toBe('GPU Server – LlamaBarn')
    expect(document.documentElement).toHaveAttribute('lang', 'es')
    expect(localStorage.getItem(LOCALE_KEY)).toBe('es')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Idioma' }), 'English')
    expect(screen.getByRole('heading', { name: 'Models' })).toBeInTheDocument()
    expect(localStorage.getItem(LOCALE_KEY)).toBe('en')
  })

  it('names each language in its own words', async () => {
    fakeBackend()
    renderApp({ locale: 'es' })
    const select = await screen.findByRole('combobox', { name: 'Idioma' })
    expect(within(select).getAllByRole('option').map((option) => [option.textContent, option.getAttribute('lang')])).toEqual([
      ['English', 'en'],
      ['Español', 'es'],
    ])
  })
})

describe('messages from the API', () => {
  it('say why a server is offline in the reader’s language', async () => {
    const backend = fakeBackend([gpu])
    backend.server(gpu.id, { online: false })
    renderApp({ locale: 'es' })
    expect(await screen.findByRole('heading', { name: 'GPU Server no está disponible' })).toBeInTheDocument()
    expect(screen.getByText('192.168.1.50:11434 ha rechazado la conexión.')).toBeInTheDocument()
    expect(screen.getByText(/^Ollama no está escuchando ahí\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled()
  })

  it('fall back to the API’s English for what has no code', async () => {
    const backend = fakeBackend([gpu])
    backend.on('GET', '/api/connections/status', () => ({
      statuses: [{ id: gpu.id, online: false, version: null, error: 'Something unusual happened.', hint: null }],
    }))
    backend.on('GET', '/api/connections/:id/status', () => ({
      id: gpu.id,
      online: false,
      version: null,
      error: 'Something unusual happened.',
      hint: null,
    }))
    renderApp({ locale: 'es' })
    expect(await screen.findByText('Something unusual happened.')).toBeInTheDocument()
  })

  it('put a field’s problem into words in the reader’s language', async () => {
    const backend = fakeBackend([gpu])
    // Another browser added the same server a moment ago: only the API knows.
    backend.on('POST', '/api/connections', () =>
      reply(409, {
        detail: 'This server is already added as “Garage”.',
        code: 'duplicate_connection',
        params: {},
        errors: { url: 'This server is already added as “Garage”.' },
        error_codes: { url: { code: 'url_duplicate', params: { name: 'Garage' } } },
      }),
    )
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: /cambiar de servidor$/ }))
    await user.click(screen.getByRole('button', { name: 'Añadir conexión' }))
    const dialog = screen.getByRole('dialog', { name: 'Añadir un servidor de Ollama' })
    await user.type(within(dialog).getByLabelText('Nombre'), 'Portátil')
    await user.type(within(dialog).getByLabelText('URL de Ollama'), 'http://192.168.1.60:11434')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))

    await waitFor(() =>
      expect(within(dialog).getByLabelText('URL de Ollama')).toHaveAccessibleDescription(
        expect.stringContaining('Este servidor ya está añadido como «Garage».'),
      ),
    )
    expect(within(dialog).getByLabelText('URL de Ollama')).toHaveFocus()
  })

  it('show the API’s own English when a field problem has no code', async () => {
    const backend = fakeBackend([gpu])
    backend.on('POST', '/api/connections', () =>
      reply(422, { detail: 'Check the URL.', errors: { url: 'That host is on a deny list.' } }),
    )
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: /cambiar de servidor$/ }))
    await user.click(screen.getByRole('button', { name: 'Añadir conexión' }))
    const dialog = screen.getByRole('dialog', { name: 'Añadir un servidor de Ollama' })
    await user.type(within(dialog).getByLabelText('Nombre'), 'Portátil')
    await user.type(within(dialog).getByLabelText('URL de Ollama'), 'http://192.168.1.60:11434')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }))
    expect(await within(dialog).findByText('That host is on a deny list.')).toBeInTheDocument()
  })

  it('say why LlamaBarn itself can’t be reached', async () => {
    const backend = fakeBackend([gpu])
    backend.fetch.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    renderApp({ locale: 'es' })
    expect(
      await screen.findByText('No se puede contactar con el servidor de LlamaBarn. Comprueba que está en marcha.'),
    ).toBeInTheDocument()
    expect(document.title).toBe('Sin respuesta – LlamaBarn')
  })
})
