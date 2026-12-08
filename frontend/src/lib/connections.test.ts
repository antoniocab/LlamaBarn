import { describe, expect, it } from 'vitest'
import { connection, gpu } from '../test/data'
import {
  PALETTE,
  chatLink,
  checkBroadcast,
  checkChatUrl,
  checkMac,
  checkName,
  defaultColor,
  findDuplicates,
  normalizeUrl,
  serverKey,
  shortHost,
  toInput,
  validateConnection,
  type ConnectionValues,
} from './connections'

function values(overrides: Partial<ConnectionValues> = {}): ConnectionValues {
  return {
    name: 'Laptop',
    url: 'http://192.168.1.60:11434',
    color: 'sky',
    chat_url: '',
    mac_address: '',
    wol_broadcast: '',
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
    ['', 'Enter the URL of the Ollama server.'],
    ['192.168.1.50:11434', 'Start the URL with http:// or https://'],
    ['ftp://gpu.lan', 'Only http:// and https:// URLs are supported.'],
    ['http://gpu lan:11434', 'A URL can’t contain spaces.'],
    ['http://:11434', 'Add the server’s address'],
    ['http://gpu.lan:99999', 'The port must be a number from 1 to 65535.'],
    ['http://gpu.lan:0', 'The port must be a number from 1 to 65535.'],
    ['http://gpu.lan:11434/?debug=1', 'Remove the ?… or #… part'],
    [`http://${'a'.repeat(2050)}`, 'That URL is too long.'],
  ])('refuses %j', (raw, message) => {
    expect(() => normalizeUrl(raw)).toThrow(message)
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
    expect(checkName('   ')).toBe('Give the server a name.')
    expect(checkName('x'.repeat(41))).toBe('Keep the name to 40 characters or fewer.')
    expect(checkName('GPU\u0007')).toBe('Use only visible characters in the name.')
  })

  it.each(['AA:BB:CC:DD:EE:FF', 'aa-bb-cc-dd-ee-ff', '  01:23:45:67:89:ab ', ''])('accepts the MAC address %j', (mac) => {
    expect(checkMac(mac)).toBeNull()
  })

  it.each(['AA:BB', 'AABBCCDDEEFF', 'AA:BB-CC:DD:EE:FF', 'GG:BB:CC:DD:EE:FF', 'AA:BB:CC:DD:EE:FF:00'])(
    'refuses the MAC address %j',
    (mac) => {
      expect(checkMac(mac)).toBe('Use six pairs of hex digits, like AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF.')
    },
  )

  it.each(['', '192.168.1.255', '255.255.255.255', '10.0.0.255'])('accepts the broadcast address %j', (address) => {
    expect(checkBroadcast(address)).toBeNull()
  })

  it.each(['192.168.1', '256.1.1.1', '01.2.3.4', 'ff02::1', 'broadcast'])('refuses the broadcast address %j', (address) => {
    expect(checkBroadcast(address)).toBe('Enter an IPv4 address, such as 192.168.1.255.')
  })

  it('chat URLs', () => {
    expect(checkChatUrl('')).toBeNull()
    expect(checkChatUrl('http://192.168.1.50:3000/?models={model}')).toBeNull()
    expect(checkChatUrl('open-webui.lan')).toBe('Start the chat URL with http:// or https://.')
    expect(checkChatUrl('http://open-webui.lan:70000')).toBe('The port must be a number from 1 to 65535.')
    expect(checkChatUrl('http://open webui.lan')).toBe('A URL can’t contain spaces.')
  })
})

describe('duplicates', () => {
  const saved = [gpu]

  it.each(['http://192.168.1.50:11434', 'HTTP://192.168.1.50:11434/', 'http://me:secret@192.168.1.50:11434'])(
    'finds the saved server at %j',
    (url) => {
      expect(findDuplicates(values({ url }), saved)).toEqual({ url: 'This server is already added as “GPU Server”.' })
    },
  )

  it('finds a saved name in another case or spacing', () => {
    expect(findDuplicates(values({ name: '  gpu   SERVER ' }), saved)).toEqual({
      name: 'There’s already a server named “GPU Server”.',
    })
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
      name: 'There’s already a server named “GPU Server”.',
      url: 'This server is already added as “GPU Server”.',
    })
  })
})

describe('validateConnection', () => {
  it('reports every field with a problem', () => {
    expect(
      validateConnection(
        values({ name: '', url: 'gpu.lan', chat_url: 'chat', mac_address: 'AA', wol_broadcast: '1.2.3' }),
        [gpu],
      ),
    ).toEqual({
      name: 'Give the server a name.',
      url: 'Start the URL with http:// or https://, e.g. http://192.168.1.50:11434.',
      chat_url: 'Start the chat URL with http:// or https://.',
      mac_address: 'Use six pairs of hex digits, like AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF.',
      wol_broadcast: 'Enter an IPv4 address, such as 192.168.1.255.',
    })
  })

  it('reports duplicates too', () => {
    expect(validateConnection(values({ name: 'GPU Server', url: gpu.url }), [gpu])).toEqual({
      name: 'There’s already a server named “GPU Server”.',
      url: 'This server is already added as “GPU Server”.',
    })
  })

  it('accepts a complete, new server', () => {
    expect(
      validateConnection(
        values({ chat_url: 'http://192.168.1.60:3000/?models={model}', mac_address: 'AA:BB:CC:DD:EE:FF' }),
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
    })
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
