import { describe, expect, it } from 'vitest'
import { ApiError, type Failure } from './api'
import { describeFailure, errorText, problemText } from './errors'
import { createI18n } from './i18n'

const en = createI18n('en').t
const es = createI18n('es').t

const refused: Failure = {
  error: 'Connection refused by 192.168.1.70:11434.',
  hint: "Ollama isn't listening there. Start it, and if it runs on another machine set OLLAMA_HOST=0.0.0.0 there so it accepts connections from the network.",
  error_code: 'refused',
  error_params: { where: '192.168.1.70:11434', port: 11434, default_port: true },
}

describe('why a server can’t be reached', () => {
  it('is said in the reader’s language', () => {
    expect(describeFailure(refused, es)).toEqual({
      error: '192.168.1.70:11434 ha rechazado la conexión.',
      hint: 'Ollama no está escuchando ahí. Arráncalo y, si está en otro equipo, configura allí OLLAMA_HOST=0.0.0.0 para que acepte conexiones desde la red.',
    })
    expect(describeFailure(refused, en).error).toBe('Connection refused by 192.168.1.70:11434.')
  })

  it('mentions Ollama’s default port when the URL has another', () => {
    const other: Failure = { ...refused, error_params: { where: 'gpu.lan:8080', port: 11434, default_port: false } }
    expect(describeFailure(other, es).hint).toMatch(/ El puerto por defecto de Ollama es el 11434\.$/)
    expect(describeFailure(other, en).hint).toMatch(/ Ollama’s default port is 11434\.$/)
    expect(describeFailure(refused, en).hint).not.toMatch(/default port/)
  })

  it('takes the values each failure needs', () => {
    const slow: Failure = {
      error: 'No answer from gpu.lan:11434 within 2 seconds.',
      hint: null,
      error_code: 'no_answer',
      error_params: { where: 'gpu.lan:11434', seconds: 2.5 },
    }
    expect(describeFailure(slow, es).error).toBe('gpu.lan:11434 no ha respondido en 2,5 s.')
  })

  it('keeps the API’s English for a code without a translation', () => {
    const odd: Failure = { error: 'Something new.', hint: 'Try this.', error_code: 'brand_new', error_params: {} }
    expect(describeFailure(odd, es)).toEqual({ error: 'Something new.', hint: 'Try this.' })
  })

  it('keeps the API’s English when it sends no code', () => {
    expect(describeFailure({ error: 'Connection refused by x:1.', hint: null }, es)).toEqual({
      error: 'Connection refused by x:1.',
      hint: null,
    })
  })
})

describe('error messages', () => {
  it('are translated by their code, with their values', () => {
    const error = new ApiError(400, 'Workstation has no MAC address.', {}, { code: 'wake_no_mac', params: { server: 'Workstation' } })
    expect(errorText(error, es)).toBe('Workstation no tiene dirección MAC. Añade una a su conexión para usar Wake-on-LAN.')
  })

  it('say why Ollama can’t be reached', () => {
    const error = new ApiError(
      502,
      'Cannot reach GPU Server: Connection refused by 192.168.1.50:11434.',
      {},
      {
        code: 'ollama_unreachable',
        params: { server: 'GPU Server', reason: 'refused', where: '192.168.1.50:11434', port: 11434, default_port: true },
      },
    )
    expect(errorText(error, es)).toBe('No se puede contactar con GPU Server: 192.168.1.50:11434 ha rechazado la conexión.')
    expect(errorText(error, en)).toBe('Cannot reach GPU Server: Connection refused by 192.168.1.50:11434.')
  })

  it('include the ones the browser side finds', () => {
    const error = new ApiError(0, 'Cannot reach the LlamaBarn server.', {}, { code: 'llamabarn_unreachable' })
    expect(errorText(error, es)).toBe('No se puede contactar con el servidor de LlamaBarn. Comprueba que está en marcha.')
    expect(errorText(new ApiError(500, 'x', {}, { code: 'http_status', params: { status: 500 } }), es)).toBe(
      'El servidor ha respondido HTTP 500.',
    )
  })

  it('keep messages without a code, such as Ollama’s own', () => {
    expect(errorText(new ApiError(404, "model 'qwen9' not found"), es)).toBe("model 'qwen9' not found")
    expect(errorText(new TypeError('Failed to fetch'), es)).toBe('Failed to fetch')
    expect(errorText('plain', es)).toBe('plain')
  })
})

describe('field problems', () => {
  it('are translated by their code', () => {
    expect(problemText({ code: 'url_duplicate', params: { name: 'GPU Server' } }, es)).toBe(
      'Este servidor ya está añadido como «GPU Server».',
    )
  })

  it('fall back to the API’s message, then to the code', () => {
    expect(problemText({ code: 'brand_new', message: 'Something new.' }, es)).toBe('Something new.')
    expect(problemText({ code: 'brand_new' }, es)).toBe('brand_new')
  })
})
