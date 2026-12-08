import type { Connection, LocalModel, ModelDetails } from '../lib/api'

export function connection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: 'gpu',
    name: 'GPU Server',
    url: 'http://192.168.1.50:11434',
    color: 'orange',
    chat_url: null,
    mac_address: null,
    wol_broadcast: null,
    ...overrides,
  }
}

export const gpu = connection()
export const laptop = connection({ id: 'laptop', name: 'Laptop', url: 'http://192.168.1.60:11434', color: 'sky' })
export const workstation = connection({
  id: 'ws',
  name: 'Workstation',
  url: 'http://192.168.1.70:11434',
  color: 'violet',
  mac_address: 'AA:BB:CC:DD:EE:FF',
  wol_broadcast: '192.168.1.255',
})

export function localModel(name: string, overrides: Partial<LocalModel> = {}): LocalModel {
  return {
    name,
    size: 5_200_000_000,
    digest: `sha256:${name.length.toString(16).padStart(64, '0')}`,
    modified_at: '2026-12-01T10:00:00Z',
    family: 'qwen3',
    families: ['qwen3'],
    parameter_size: '8.2B',
    quantization_level: 'Q4_K_M',
    format: 'gguf',
    parent_model: null,
    remote_host: null,
    ...overrides,
  }
}

export function modelDetails(name: string, overrides: Partial<ModelDetails> = {}): ModelDetails {
  return {
    name,
    parameters: { temperature: 0.6, top_p: 0.95 },
    system: null,
    family: 'qwen3',
    parameter_size: '8.2B',
    quantization_level: 'Q4_K_M',
    format: 'gguf',
    architecture: 'qwen3',
    context_length: 40960,
    parameter_count: 8_190_735_360,
    capabilities: ['completion', 'tools'],
    modified_at: '2026-12-01T10:00:00Z',
    ...overrides,
  }
}
