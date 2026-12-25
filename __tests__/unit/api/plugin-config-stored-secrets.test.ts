/**
 * `/api/v1/plugins/[name]` and the settings a plugin marks as secret.
 *
 * `?action=get-config` and the answer of `?action=set-config` give a
 * placeholder for a secret or password field that holds a stored value, never
 * the value. `set-config` reads the placeholder back as "keep what is stored":
 * the key is left out of the write, which merges over the stored config.
 *
 * The plugin, its fields and its values are invented.
 */

import { GET, POST } from '@/server/routes/v1/plugins/[name]/route'
import { getPlugin, pluginRegistry } from '@/lib/plugins/registry'
import { STORED_SECRET_PLACEHOLDER } from '@/lib/plugins/stored-secret'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '../lib/fixtures/mock-repositories'

jest.mock('@/lib/plugins/registry', () => ({
  getPlugin: jest.fn(),
  pluginRegistry: { has: jest.fn(), get: jest.fn() },
}))

const PLUGIN = 'qtap-plugin-signal-lamp'
const MANIFEST = {
  name: PLUGIN,
  title: 'Signal Lamp',
  configSchema: [
    { key: 'stations', type: 'textarea', secret: true, default: '[]' },
    { key: 'passkey', type: 'password' },
    { key: 'relay', type: 'url' },
    { key: 'interval', type: 'number', default: 30, min: 5, max: 120 },
  ],
}
const STATIONS = '[{"name":"north-pier","bearerToken":"lamp-oil-7731"}]'
const PASSKEY = 'heliograph-4409'

const mockRepos = createMockRepositoryContainer() as any

/** The stored row, and a write that merges over it as the repository does. */
let stored: Record<string, unknown> | null

function request(method: 'GET' | 'POST', action: string, body?: unknown) {
  const url = `http://localhost/api/v1/plugins/${PLUGIN}?action=${action}`
  const req = { url, method, headers: new Headers(), json: async () => body } as any
  const handler = method === 'GET' ? GET : POST
  return (handler as any)(req, { params: Promise.resolve({ name: PLUGIN }) }) as Promise<Response>
}

const getConfig = () => request('GET', 'get-config')
const setConfig = (config: Record<string, unknown>) => request('POST', 'set-config', { config })

beforeEach(() => {
  jest.clearAllMocks()
  stored = { stations: STATIONS, passkey: PASSKEY, relay: 'https://relay.example/in', interval: 45 }
  mockRepos.pluginConfigs.findByPlugin = jest.fn(async () => (stored ? { pluginName: PLUGIN, config: stored } : null))
  mockRepos.pluginConfigs.upsertForPlugin = jest.fn(async (_name: string, config: Record<string, unknown>) => {
    stored = { ...(stored ?? {}), ...config }
    return { pluginName: PLUGIN, config: stored }
  })
  jest.mocked(getRepositories).mockReturnValue(mockRepos)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos)
  setupAuthMocks(getServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos)
  jest.mocked(pluginRegistry.has).mockReturnValue(true)
  jest.mocked(pluginRegistry.get).mockReturnValue({ manifest: MANIFEST } as never)
  jest.mocked(getPlugin).mockReturnValue({ manifest: MANIFEST } as never)
})

describe('get-config', () => {
  it('answers a placeholder for each stored secret, and the other settings as they are', async () => {
    const response = await getConfig()

    expect(response.status).toBe(200)
    const text = await response.text()
    expect(JSON.parse(text).config).toEqual({
      stations: STORED_SECRET_PLACEHOLDER,
      passkey: STORED_SECRET_PLACEHOLDER,
      relay: 'https://relay.example/in',
      interval: 45,
    })
    // Not in the config, and not anywhere else in the answer.
    expect(text).not.toContain('lamp-oil-7731')
    expect(text).not.toContain(PASSKEY)
  })

  it('answers the plugin default and a blank as they are: neither is a stored secret', async () => {
    stored = { stations: '[]', passkey: '' }
    const { config } = await (await getConfig()).json()
    expect(config).toEqual({ stations: '[]', passkey: '', interval: 30 })

    stored = null
    expect((await (await getConfig()).json()).config).toEqual({ stations: '[]', interval: 30 })
  })

  it('answers a placeholder for a stored key the schema no longer declares', async () => {
    stored = { relay: 'https://relay.example/in', oldPasskey: 'semaphore-1180' }
    const text = await (await getConfig()).text()
    expect(JSON.parse(text).config).toMatchObject({ relay: 'https://relay.example/in', oldPasskey: STORED_SECRET_PLACEHOLDER })
    expect(text).not.toContain('semaphore-1180')
  })
})

describe('set-config', () => {
  it('keeps a stored secret whose placeholder comes back, and saves the rest', async () => {
    const response = await setConfig({
      stations: STORED_SECRET_PLACEHOLDER,
      passkey: STORED_SECRET_PLACEHOLDER,
      relay: 'https://relay.example/out',
      interval: 60,
    })

    expect(response.status).toBe(200)
    // The secrets are left out of the write; the merge keeps them.
    expect(mockRepos.pluginConfigs.upsertForPlugin).toHaveBeenCalledWith(PLUGIN, { relay: 'https://relay.example/out', interval: 60 })
    expect(stored).toEqual({ stations: STATIONS, passkey: PASSKEY, relay: 'https://relay.example/out', interval: 60 })
  })

  it('saves a new value for a secret, and answers the placeholder, not the value', async () => {
    const response = await setConfig({ stations: STORED_SECRET_PLACEHOLDER, passkey: 'aldis-2256', relay: 'https://relay.example/in', interval: 45 })

    const text = await response.text()
    expect(stored).toMatchObject({ stations: STATIONS, passkey: 'aldis-2256' })
    expect(JSON.parse(text).config).toEqual({
      stations: STORED_SECRET_PLACEHOLDER,
      passkey: STORED_SECRET_PLACEHOLDER,
      relay: 'https://relay.example/in',
      interval: 45,
    })
    expect(text).not.toContain('aldis-2256')
    expect(text).not.toContain('lamp-oil-7731')
  })

  it('clears a secret that is saved blank', async () => {
    await setConfig({ stations: STORED_SECRET_PLACEHOLDER, passkey: '', interval: 45 })
    expect(stored).toMatchObject({ stations: STATIONS, passkey: '' })
  })

  it('never stores the placeholder: with nothing stored it writes nothing for that field, not even its default', async () => {
    stored = null
    const response = await setConfig({ stations: STORED_SECRET_PLACEHOLDER, passkey: STORED_SECRET_PLACEHOLDER, interval: 20 })

    expect(response.status).toBe(200)
    expect(mockRepos.pluginConfigs.upsertForPlugin).toHaveBeenCalledWith(PLUGIN, { interval: 20 })
    expect(JSON.stringify(stored)).not.toContain(STORED_SECRET_PLACEHOLDER)
  })

  it('reads the placeholder as a plain value in a field that is not secret', async () => {
    await setConfig({ stations: STORED_SECRET_PLACEHOLDER, relay: STORED_SECRET_PLACEHOLDER })
    expect(stored).toMatchObject({ relay: STORED_SECRET_PLACEHOLDER, stations: STATIONS })
  })
})
