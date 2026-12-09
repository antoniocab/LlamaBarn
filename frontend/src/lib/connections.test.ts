import { describe, expect, it } from 'vitest'
import { connection, gpu } from '../test/data'
import { problemText } from './errors'
import { createI18n } from './i18n'
import {
  PALETTE,
  ProblemError,
  chatLink,
  checkBroadcast,
  checkChatUrl,
  checkMac,
  checkGb,
  checkName,
  defaultColor,
  findDuplicates,
  gbText,
  normalizeUrl,
  parseGb,
  serverKey,
  shortHost,
  toInput,
  validateConnection,
  type ConnectionValues,
} from './connections'

const english = createI18n('en').t
const spanish = createI18n('es').t

/** What normalizeUrl throws: the problem's code, and its values if any. */
function thrown(raw: string) {
  try {
    normalizeUrl(raw)
  } catch (error) {
    return error instanceof ProblemError ? error.problem : error
  }
  return null
}

function values(overrides: Partial<ConnectionValues> = {}): ConnectionValues {
  return {
    name: 'Laptop',
    url: 'http://192.168.1.60:11434',
    color: 'sky',
    chat_url: '',
    mac_address: '',
    wol_broadcast: '',
    vram_gb: '',
    ram_gb: '',
    ...overrides,
  }
}

describe('normalizeUrl', () => {
  it.each([
    ['http://192.168.1.50:11434', 'http://192.168.1.50:11434'],
    ['  HTTP://GPU.local:11434/  ', 'http://gpu.local:11434'],
    ['http://ollama.lan:80', 'http://ollama.lan'],
    ['https://ollama.example:443/', 'https://ollama.example'],
    ['http://[::1]:11434', 'http://[::1]:11434'],
    ['https://proxy.lan/ollama//', 'https://proxy.lan/ollama'],
    ['http://me:secret@gpu.lan:11434', 'http://me:secret@gpu.lan:11434'],
  ])('%j becomes %j', (raw, expected) => {
    expect(normalizeUrl(raw)).toBe(expected)
  })

  it.each([
    ['', 'url_required'],
    ['192.168.1.50:11434', 'url_no_scheme'],
    ['ftp://gpu.lan', 'url_bad_scheme'],
    ['http://gpu lan:11434', 'url_spaces'],
    ['http://:11434', 'url_no_host'],
    ['http://gpu.lan:99999', 'url_bad_port'],
    ['http://gpu.lan:0', 'url_bad_port'],
    ['http://gpu.lan:11434/?debug=1', 'url_query'],
    [`http://${'a'.repeat(2050)}`, 'url_too_long'],
  ])('refuses %j', (raw, code) => {
    expect(thrown(raw)).toEqual({ code })
  })

  it('says why in the reader’s language', () => {
    const problem = thrown('192.168.1.50:11434') as { code: string }
    expect(problemText(problem, english)).toBe('Start the URL with http:// or https://, e.g. http://192.168.1.50:11434.')
    expect(problemText(problem, spanish)).toBe('Empieza la URL por http:// o https://, p. ej. http://192.168.1.50:11434.')
  })
})

describe('addresses', () => {
  it('compares servers without their credentials', () => {
    expect(serverKey('http://me:secret@gpu.lan:11434')).toBe(serverKey('http://gpu.lan:11434'))
  })

  it.each([
    ['http://192.168.1.50:11434', '192.168.1.50:11434'],
    ['http://gpu.lan', 'gpu.lan:80'],
    ['https://gpu.lan/ollama', 'gpu.lan:443'],
  ])('shows %j as %j', (url, host) => {
    expect(shortHost(url)).toBe(host)
  })
})

describe('field checks', () => {
  it('names', () => {
    expect(checkName('  GPU   Server ')).toBeNull()
    expect(checkName('   ')).toEqual({ code: 'name_required' })
    expect(checkName('x'.repeat(41))).toEqual({ code: 'name_too_long', params: { max: 40 } })
    expect(checkName('GPU\u0007')).toEqual({ code: 'name_invisible' })
    expect(problemText(checkName('x'.repeat(41))!, english)).toBe('Keep the name to 40 characters or fewer.')
  })

  it.each(['AA:BB:CC:DD:EE:FF', 'aa-bb-cc-dd-ee-ff', '  01:23:45:67:89:ab ', ''])('accepts the MAC address %j', (mac) => {
    expect(checkMac(mac)).toBeNull()
  })

  it.each(['AA:BB', 'AABBCCDDEEFF', 'AA:BB-CC:DD:EE:FF', 'GG:BB:CC:DD:EE:FF', 'AA:BB:CC:DD:EE:FF:00'])(
    'refuses the MAC address %j',
    (mac) => {
      expect(checkMac(mac)).toEqual({ code: 'mac_invalid' })
    },
  )

  it.each(['', '192.168.1.255', '255.255.255.255', '10.0.0.255'])('accepts the broadcast address %j', (address) => {
    expect(checkBroadcast(address)).toBeNull()
  })

  it.each(['192.168.1', '256.1.1.1', '01.2.3.4', 'ff02::1', 'broadcast'])('refuses the broadcast address %j', (address) => {
    expect(checkBroadcast(address)).toEqual({ code: 'broadcast_invalid' })
  })

  it('chat URLs', () => {
    expect(checkChatUrl('')).toBeNull()
    expect(checkChatUrl('http://192.168.1.50:3000/?models={model}')).toBeNull()
    expect(checkChatUrl('open-webui.lan')).toEqual({ code: 'chat_url_no_scheme' })
    expect(checkChatUrl('http://open-webui.lan:70000')).toEqual({ code: 'url_bad_port' })
    expect(checkChatUrl('http://open webui.lan')).toEqual({ code: 'url_spaces' })
    expect(checkChatUrl('http://')).toEqual({ code: 'chat_url_no_host' })
    expect(problemText(checkChatUrl('http://')!, english)).toBe(
      'Add the chat app’s address, e.g. http://192.168.1.50:3000/?models={model}.',
    )
  })
})

describe('duplicates', () => {
  const saved = [gpu]

  it.each(['http://192.168.1.50:11434', 'HTTP://192.168.1.50:11434/', 'http://me:secret@192.168.1.50:11434'])(
    'finds the saved server at %j',
    (url) => {
      expect(findDuplicates(values({ url }), saved)).toEqual({
        url: { code: 'url_duplicate', params: { name: 'GPU Server' } },
      })
    },
  )

  it('finds a saved name in another case or spacing', () => {
    const found = findDuplicates(values({ name: '  gpu   SERVER ' }), saved)
    expect(found).toEqual({ name: { code: 'name_duplicate', params: { name: 'GPU Server' } } })
    expect(problemText(found.name!, english)).toBe('There’s already a server named “GPU Server”.')
    expect(problemText(found.name!, spanish)).toBe('Ya hay un servidor llamado «GPU Server».')
  })

  it('tells servers on other ports apart', () => {
    expect(findDuplicates(values({ url: 'http://192.168.1.50:11435' }), saved)).toEqual({})
  })

  it('leaves out the server being edited', () => {
    expect(findDuplicates(values({ name: 'GPU Server', url: gpu.url }), saved, gpu.id)).toEqual({})
  })

  it('still compares an edited server with the others', () => {
    const laptop = connection({ id: 'laptop', name: 'Laptop', url: 'http://192.168.1.60:11434' })
    expect(findDuplicates(values({ name: 'GPU server', url: gpu.url }), [gpu, laptop], laptop.id)).toEqual({
      name: { code: 'name_duplicate', params: { name: 'GPU Server' } },
      url: { code: 'url_duplicate', params: { name: 'GPU Server' } },
    })
  })
})

describe('validateConnection', () => {
  it('reports every field with a problem', () => {
    expect(
      validateConnection(
        values({
          name: '',
          url: 'gpu.lan',
          chat_url: 'chat',
          mac_address: 'AA',
          wol_broadcast: '1.2.3',
          vram_gb: 'lots',
          ram_gb: '0',
        }),
        [gpu],
      ),
    ).toEqual({
      name: { code: 'name_required' },
      url: { code: 'url_no_scheme' },
      chat_url: { code: 'chat_url_no_scheme' },
      mac_address: { code: 'mac_invalid' },
      wol_broadcast: { code: 'broadcast_invalid' },
      vram_gb: { code: 'vram_invalid', params: { max: 4096 } },
      ram_gb: { code: 'ram_invalid', params: { max: 4096 } },
    })
  })

  it('reports duplicates too', () => {
    expect(validateConnection(values({ name: 'GPU Server', url: gpu.url }), [gpu])).toEqual({
      name: { code: 'name_duplicate', params: { name: 'GPU Server' } },
      url: { code: 'url_duplicate', params: { name: 'GPU Server' } },
    })
  })

  it('accepts a complete, new server', () => {
    expect(
      validateConnection(
        values({
          chat_url: 'http://192.168.1.60:3000/?models={model}',
          mac_address: 'AA:BB:CC:DD:EE:FF',
          vram_gb: '24',
          ram_gb: '63,5',
        }),
        [gpu],
      ),
    ).toEqual({})
  })
})

describe('toInput', () => {
  it('trims everything and sends empty optional fields as null', () => {
    expect(
      toInput(
        values({
          name: '  Work   station ',
          url: ' http://192.168.1.70:11434 ',
          color: '',
          chat_url: '   ',
          mac_address: ' aa-bb-cc-dd-ee-ff ',
        }),
      ),
    ).toEqual({
      name: 'Work station',
      url: 'http://192.168.1.70:11434',
      color: null,
      chat_url: null,
      mac_address: 'aa-bb-cc-dd-ee-ff',
      wol_broadcast: null,
      vram_gb: null,
      ram_gb: null,
    })
  })

  it('sends memory as a number of GB, read with a point or a comma', () => {
    expect(toInput(values({ vram_gb: ' 24 ', ram_gb: '63,5' }))).toMatchObject({ vram_gb: 24, ram_gb: 63.5 })
    expect(toInput(values({ vram_gb: '23.96', ram_gb: '' }))).toMatchObject({ vram_gb: 24, ram_gb: null })
  })
})

describe('memory in GB', () => {
  it.each([
    ['24', 24],
    [' 7.5 ', 7.5],
    ['7,5', 7.5],
    ['15.62', 15.6],
    ['23,96', 24],
    ['0.1', 0.1],
    ['4096', 4096],
    ['', null],
    ['   ', null],
  ])('reads %j as %s', (raw, expected) => {
    expect(parseGb(raw)).toBe(expected)
    expect(checkGb(raw, 'vram_invalid')).toBeNull()
  })

  it.each(['0', '-8', '0,04', '4096.1', '5000', 'lots', '24 GB', '1,024', '1.024', '1e3', '.5', 'NaN', 'Infinity'])(
    'refuses %j, as the API does',
    (raw) => {
      expect(parseGb(raw)).toBeNaN()
      expect(checkGb(raw, 'vram_invalid')).toEqual({ code: 'vram_invalid', params: { max: 4096 } })
      expect(checkGb(raw, 'ram_invalid')).toEqual({ code: 'ram_invalid', params: { max: 4096 } })
    },
  )

  it('shows saved GB with the language’s decimal sign', () => {
    expect(gbText(24)).toBe('24')
    expect(gbText(7.5)).toBe('7.5')
    expect(gbText(7.5, ',')).toBe('7,5')
    expect(gbText(null, ',')).toBe('')
  })

  it('says what is wrong in the reader’s language', () => {
    const vram = checkGb('lots', 'vram_invalid')!
    expect(problemText(vram, english)).toBe(
      'Enter the VRAM in GB, a number from 0.1 to 4096 such as 24 or 7.5, or leave it empty.',
    )
    expect(problemText(checkGb('0', 'ram_invalid')!, spanish)).toBe(
      'Escribe la RAM en GB, un número de 0,1 a 4096 como 64 o 15,5, o déjalo vacío.',
    )
  })
})

describe('chatLink', () => {
  it('puts the encoded model name in place of {model}', () => {
    expect(chatLink('http://192.168.1.50:3000/?models={model}', 'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M')).toBe(
      'http://192.168.1.50:3000/?models=hf.co%2Funsloth%2FQwen3-8B-GGUF%3AQ4_K_M',
    )
  })

  it('replaces every {model}', () => {
    expect(chatLink('http://chat.lan/{model}?m={model}', 'qwen3:8b')).toBe('http://chat.lan/qwen3%3A8b?m=qwen3%3A8b')
  })

  it('keeps a chat URL without {model} as it is', () => {
    expect(chatLink('http://chat.lan/', 'qwen3:8b')).toBe('http://chat.lan/')
  })

  it.each([null, undefined, '', 'javascript:alert(1)//{model}', 'not a url {model}'])('gives no link for %j', (url) => {
    expect(chatLink(url, 'qwen3:8b')).toBeNull()
  })
})

describe('defaultColor', () => {
  it('picks the first color no server uses', () => {
    expect(defaultColor([])).toBe('orange')
    expect(defaultColor([{ color: 'orange' }, { color: 'amber' }, { color: null }])).toBe('lime')
  })

  it('starts over once every color is taken', () => {
    expect(defaultColor(PALETTE.map((swatch) => ({ color: swatch.id })))).toBe('orange')
  })
})
