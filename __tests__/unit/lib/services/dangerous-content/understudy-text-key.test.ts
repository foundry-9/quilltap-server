/**
 * The Concierge's text understudy and the profile's API key (#622).
 *
 * A connection profile whose provider needs no key (a local server) stands in
 * without one and is handed `''`, whether it is the desk's configured text
 * profile or one ticked "Uncensored-compatible". A provider that needs a key,
 * and one no installed plugin answers to, is still passed over without one,
 * or when its key row is gone. A Courier profile is never offered.
 */

import { getRepositories } from '@/lib/repositories/factory'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { resolveUncensoredTextUnderstudy } from '@/lib/services/dangerous-content/understudy'
import {
  DEFAULT_CONCIERGE_SETTINGS,
  resolveConciergeSettings,
} from '@/lib/services/dangerous-content/resolver.service'
// The real registry, filled with made-up plugins below.
import { providerRegistry } from '@/lib/plugins/provider-registry'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/logging/create-logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { createServiceLogger: () => log }
})

function textPlugin(providerName: string, requiresApiKey: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey, requiresBaseUrl: false },
  } as any
}

const conn = (id: string, provider: string, apiKeyId: string | null, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Profile ${id}`,
  provider,
  modelName: 'model-1',
  apiKeyId,
  transport: 'api',
  isDangerousCompatible: false,
  supportsImageUpload: false,
  ...extra,
})

function wire(connections: ReturnType<typeof conn>[], keyRows: Record<string, { key_value: string } | null> = {}) {
  jest.mocked(getRepositories).mockReturnValue({
    connections: {
      findById: jest.fn(async (id: string) => connections.find((c) => c.id === id) ?? null),
      findAll: jest.fn(async () => connections),
      findApiKeyById: jest.fn(async (id: string) => keyRows[id] ?? null),
    },
  } as never)
}

const policy = (textProfileId: string | null = null) => resolveConciergeSettings(
  { conciergeSettings: { ...DEFAULT_CONCIERGE_SETTINGS, uncensoredTextProfileId: textProfileId } },
  { conciergeMode: 'moderated' },
)

const understudy = (textProfileId: string | null = null) =>
  resolveUncensoredTextUnderstudy({ userId: 'user-1', conciergePolicy: policy(textProfileId) })

const log = createServiceLogger('test') as unknown as { warn: jest.Mock }
const noKeyWarnings = () =>
  log.warn.mock.calls.filter(([message]) => String(message).includes('has no usable API key'))

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([textPlugin('HEARTH_LOCAL', false), textPlugin('ACME_CHAT', true)])
})

describe('the configured uncensored text profile', () => {
  it('is taken without a key when its provider needs none, and handed an empty key', async () => {
    wire([
      conn('local', 'HEARTH_LOCAL', null),
      conn('scan', 'ACME_CHAT', 'key-scan', { isDangerousCompatible: true }),
    ], { 'key-scan': { key_value: 'sk-invented-1' } })
    await expect(understudy('local')).resolves.toMatchObject({ profile: { id: 'local' }, apiKey: '' })
    expect(noKeyWarnings()).toHaveLength(0)
  })

  it('is passed over without a key when its provider needs one, with the warning', async () => {
    wire([
      conn('hosted', 'ACME_CHAT', null),
      conn('scan', 'ACME_CHAT', 'key-scan', { isDangerousCompatible: true }),
    ], { 'key-scan': { key_value: 'sk-invented-2' } })
    await expect(understudy('hosted')).resolves.toMatchObject({ profile: { id: 'scan' }, apiKey: 'sk-invented-2' })
    expect(noKeyWarnings()).toHaveLength(1)
  })

  it('is passed over without a key when no installed plugin answers to its provider', async () => {
    wire([conn('gone', 'GONE_CHAT', null)])
    await expect(understudy('gone')).resolves.toBeNull()
    expect(noKeyWarnings()).toHaveLength(1)
  })

  it('is passed over when the key it names is gone, even on a provider that needs none', async () => {
    wire([conn('dangling', 'HEARTH_LOCAL', 'key-gone')], { 'key-gone': null })
    await expect(understudy('dangling')).resolves.toBeNull()
  })

  it('still sends the key it holds when its provider needs none', async () => {
    wire([conn('local-keyed', 'HEARTH_LOCAL', 'key-1')], { 'key-1': { key_value: 'sk-invented-3' } })
    await expect(understudy('local-keyed')).resolves.toMatchObject({ apiKey: 'sk-invented-3' })
  })

  it('is never a Courier profile', async () => {
    wire([conn('courier', 'ACME_CHAT', null, { transport: 'courier', isDangerousCompatible: true })])
    await expect(understudy('courier')).resolves.toBeNull()
  })
})

describe('the scan of uncensored-compatible profiles', () => {
  it('takes a keyless local profile, in its turn, with an empty key', async () => {
    wire([
      conn('hosted-no-key', 'ACME_CHAT', null, { isDangerousCompatible: true }),
      conn('local', 'HEARTH_LOCAL', null, { isDangerousCompatible: true }),
      conn('hosted', 'ACME_CHAT', 'key-h', { isDangerousCompatible: true }),
    ], { 'key-h': { key_value: 'sk-invented-4' } })
    await expect(understudy()).resolves.toMatchObject({ profile: { id: 'local' }, apiKey: '' })
  })

  it('passes over a provider that needs a key and has none', async () => {
    wire([conn('hosted-no-key', 'ACME_CHAT', null, { isDangerousCompatible: true })])
    await expect(understudy()).resolves.toBeNull()
  })
})
