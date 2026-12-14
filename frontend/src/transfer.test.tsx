import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { fakeBackend } from './test/backend'
import { gpu, laptop } from './test/data'
import { renderApp } from './test/render'

function exportFile(content: unknown, name = 'llamabarn-connections-2026-12-08.json'): File {
  return new File([typeof content === 'string' ? content : JSON.stringify(content)], name, { type: 'application/json' })
}

const fileField = () => screen.getByTestId('import-file')
const serverList = () => screen.getByRole('list', { name: 'Ollama servers' })

/** An export of three servers: one new, one already saved, one without a URL. */
const mixed = {
  connections: [
    { id: 'old-laptop', name: 'Laptop', url: 'http://192.168.1.60:11434', color: 'sky' },
    { id: 'old-gpu', name: 'GPU box', url: 'http://192.168.1.50:11434/', color: 'orange' },
    { name: 'Broken', url: '' },
  ],
}

describe('exporting', () => {
  it('downloads every server from the server menu, and says what the file holds', async () => {
    fakeBackend([gpu, laptop])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    const link = screen.getByRole('link', { name: 'Export' })
    expect(link).toHaveAttribute('href', '/api/connections/export')
    expect(link).toHaveAttribute('download')
    expect(link).toHaveAccessibleDescription(
      'Download all servers as JSON without URL usernames or passwords. Re-enter them after importing.',
    )
  })
})

describe('importing from the server menu', () => {
  it('adds the new servers and says which entries were skipped and why', async () => {
    const backend = fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Import…' }))
    await user.upload(fileField(), exportFile(mixed))

    const dialog = await screen.findByRole('dialog', { name: 'Import connections' })
    const summary = await within(dialog).findByRole('status')
    await waitFor(() => expect(summary).toHaveTextContent('Imported 1 server.'))
    expect(summary).toHaveTextContent('Skipped 2 entries:')
    expect(summary).toHaveTextContent('“GPU box” (already saved)')
    expect(summary).toHaveTextContent('Ollama URL: This server is already added as “GPU Server”.')
    expect(summary).toHaveTextContent('“Broken” (not valid)')
    expect(summary).toHaveTextContent('Ollama URL: Enter the URL of the Ollama server.')

    expect(backend.calls).toContainEqual(
      expect.objectContaining({ method: 'POST', path: '/api/connections/import', body: mixed }),
    )
    expect(backend.connections.map((connection) => connection.name)).toEqual(['GPU Server', 'Laptop'])

    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(dialog).not.toBeVisible()
    await user.click(screen.getByRole('button', { name: /change server$/ }))
    expect(within(serverList()).getByRole('button', { name: /^Laptop/ })).toBeInTheDocument()
  })

  it('takes a plain list of connections too', async () => {
    const backend = fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Import…' }))
    await user.upload(fileField(), exportFile([{ name: 'Laptop', url: 'http://192.168.1.60:11434' }]))
    expect(await screen.findByText('Imported 1 server.')).toBeInTheDocument()
    expect(backend.connections).toHaveLength(2)
  })

  it.each([
    ['not JSON at all', 'That file isn’t valid JSON.'],
    [{ servers: [] }, 'That file has no list of connections. Choose a file exported from LlamaBarn.'],
  ])('refuses a file with %j', async (content, message) => {
    const backend = fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Import…' }))
    await user.upload(fileField(), exportFile(content))
    const dialog = await screen.findByRole('dialog', { name: 'Import connections' })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
    expect(backend.count('POST', '/api/connections/import')).toBe(0)
  })

  it('says when nothing was imported', async () => {
    fakeBackend([gpu])
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: /change server$/ }))
    await user.click(screen.getByRole('button', { name: 'Import…' }))
    await user.upload(fileField(), exportFile({ connections: [gpu] }))
    expect(await screen.findByText('No server was imported.')).toBeInTheDocument()
    expect(screen.getByText('Skipped 1 entry:')).toBeInTheDocument()
  })

  it('in Spanish', async () => {
    fakeBackend([gpu])
    const { user } = renderApp({ locale: 'es' })
    await user.click(await screen.findByRole('button', { name: /cambiar de servidor$/ }))
    expect(screen.getByRole('link', { name: 'Exportar' })).toHaveAccessibleDescription(
      'Descarga los servidores en JSON sin los usuarios ni las contraseñas de las URL. Vuelve a introducirlos al importar.',
    )
    await user.click(screen.getByRole('button', { name: 'Importar…' }))
    await user.upload(fileField(), exportFile(mixed))
    const dialog = await screen.findByRole('dialog', { name: 'Importar conexiones' })
    const summary = await within(dialog).findByRole('status')
    await waitFor(() => expect(summary).toHaveTextContent('Se ha importado 1 servidor.'))
    expect(summary).toHaveTextContent('Se han omitido 2 entradas:')
    expect(summary).toHaveTextContent('«GPU box» (ya está guardado)')
    expect(summary).toHaveTextContent('URL de Ollama: Este servidor ya está añadido como «GPU Server».')
  })
})

describe('importing on the welcome screen', () => {
  it('opens the dashboard once servers are imported', async () => {
    const backend = fakeBackend()
    const { user } = renderApp()
    expect(await screen.findByText('Moving from another LlamaBarn?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Import its connections' }))
    await user.upload(fileField(), exportFile({ connections: [gpu, laptop] }))

    const dialog = await screen.findByRole('dialog', { name: 'Import connections' })
    expect(await within(dialog).findByText('Imported 2 servers.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))

    expect(await screen.findByRole('heading', { name: 'Models' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /change server$/ })).toHaveAccessibleName(/^GPU Server/)
    expect(backend.connections.map((connection) => connection.name)).toEqual(['GPU Server', 'Laptop'])
  })

  it('stays when nothing was imported', async () => {
    fakeBackend()
    const { user } = renderApp()
    await user.click(await screen.findByRole('button', { name: 'Import its connections' }))
    await user.upload(fileField(), exportFile({ connections: [{ name: 'Broken' }] }))
    const dialog = await screen.findByRole('dialog', { name: 'Import connections' })
    expect(await within(dialog).findByText('No server was imported.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Welcome to LlamaBarn' })).toBeInTheDocument()
  })
})
