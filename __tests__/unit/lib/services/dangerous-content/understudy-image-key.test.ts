/**
 * The Concierge's image understudy and the profile's API key (profile-kernel
 * spec §5.8).
 *
 * For a provider that needs a key — every bundled image provider — a
 * candidate without a key, or whose key row is gone or empty, is passed over
 * as before; a provider no installed plugin answers to is taken when it has a
 * key. A plugin whose image provider needs no key stands in without one and
 * is handed `''`. The text understudy asks the same door (#622; its own
 * cases are in `understudy-text-key.test.ts`).
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import { getRepositories } from '@/lib/repositories/factory'
import {
  resolveUncensoredImageUnderstudy,
  resolveUncensoredTextUnderstudy,
} from '@/lib/services/dangerous-content/understudy'
import {
  DEFAULT_CONCIERGE_SETTINGS,
  resolveConciergeSettings,
} from '@/lib/services/dangerous-content/resolver.service'
// The real registry, filled with made-up plugins below.
import { providerRegistry } from '@/lib/plugins/provider-registry'

function imagePlugin(providerName: string, requiresApiKey: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey, requiresBaseUrl: false },
    image: { createProvider: () => ({ supportedModels: [] }) },
  } as any
}

const image = (id: string, provider: string, apiKeyId: string | null) => ({
  id, name: `Image ${id}`, provider, modelName: 'paint-1', apiKeyId, isDangerousCompatible: true,
})

function wire(images: ReturnType<typeof image>[], keyRows: Record<string, { key_value: string } | null>, connections: unknown[] = []) {
  jest.mocked(getRepositories).mockReturnValue({
    connections: {
      findById: jest.fn(async () => null),
      findAll: jest.fn(async () => connections),
      findApiKeyById: jest.fn(async (id: string) => keyRows[id] ?? null),
    },
    imageProfiles: {
      findById: jest.fn(async (id: string) => images.find((p) => p.id === id) ?? null),
      findAll: jest.fn(async () => images),
    },
  } as never)
}

const policy = () => resolveConciergeSettings(
  { conciergeSettings: { ...DEFAULT_CONCIERGE_SETTINGS } },
  { conciergeMode: 'moderated' },
)

const understudy = () => resolveUncensoredImageUnderstudy({ userId: 'user-1', conciergePolicy: policy() })

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([imagePlugin('ACME_PAINT', true), imagePlugin('EASEL', false)])
})

describe('a provider that needs a key', () => {
  it('passes over a candidate without a key, or whose key row is gone or empty', async () => {
    wire(
      [image('no-key', 'ACME_PAINT', null), image('gone', 'ACME_PAINT', 'key-gone'), image('empty', 'ACME_PAINT', 'key-empty'), image('good', 'ACME_PAINT', 'key-good')],
      { 'key-gone': null, 'key-empty': { key_value: '' }, 'key-good': { key_value: 'sk-invented-6' } },
    )
    await expect(understudy()).resolves.toMatchObject({ profile: { id: 'good' }, apiKey: 'sk-invented-6' })
  })

  it('answers null when no candidate has a key', async () => {
    wire([image('no-key', 'ACME_PAINT', null)], {})
    await expect(understudy()).resolves.toBeNull()
  })
})

describe('a provider no installed plugin answers to', () => {
  it('is passed over without a key and taken with one', async () => {
    wire([image('no-key', 'GONE_PAINT', null), image('keyed', 'GONE_PAINT', 'key-1')], { 'key-1': { key_value: 'sk-invented-7' } })
    await expect(understudy()).resolves.toMatchObject({ profile: { id: 'keyed' }, apiKey: 'sk-invented-7' })
  })
})

describe('a plugin whose image provider needs no key', () => {
  it('stands in without a key and is handed an empty key', async () => {
    wire([image('keyless', 'EASEL', null)], {})
    await expect(understudy()).resolves.toMatchObject({ profile: { id: 'keyless' }, apiKey: '' })
  })
})

describe('the text understudy', () => {
  it('takes a connection profile without a key when its provider needs none (#622)', async () => {
    wire([], {}, [{
      id: 'text-1', name: 'Text', provider: 'EASEL', modelName: 'm', apiKeyId: null,
      transport: 'api', isDangerousCompatible: true, supportsImageUpload: false,
    }])
    await expect(resolveUncensoredTextUnderstudy({ userId: 'user-1', conciergePolicy: policy() }))
      .resolves.toMatchObject({ profile: { id: 'text-1' }, apiKey: '' })
  })
})
