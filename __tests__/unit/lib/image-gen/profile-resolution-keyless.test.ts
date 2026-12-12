/**
 * Image profile resolution and keyless providers (profile-kernel spec §5.8).
 *
 * "Usable" used to mean "has an `apiKeyId`". It now means "has a key, or its
 * provider needs none", the provider's answer read from the provider
 * catalogue. A provider that needs a key, and one no installed plugin answers
 * to, behave exactly as before: a profile without a key is passed over. A
 * plugin whose image provider declares `requiresApiKey: false` is usable
 * without one.
 *
 * The registry here is the real one, filled with made-up plugins.
 */

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

import {
  resolveAvatarImageProfile,
  resolveImageProfileForChat,
  resolveWardrobeImageProfile,
} from '@/lib/image-gen/profile-resolution'
import { loadInstanceDefaultImageProfileId } from '@/lib/settings/chat-ladder-context'
import { getInstanceSettings } from '@/lib/instance-settings'
import { providerRegistry } from '@/lib/plugins/provider-registry'

/** A made-up image plugin, as far as the catalogue's key question reads one. */
function imagePlugin(providerName: string, requiresApiKey: boolean, legacyNames: string[] = []) {
  return {
    metadata: { providerName, displayName: providerName, legacyNames },
    config: { requiresApiKey, requiresBaseUrl: false },
    image: { createProvider: () => ({ supportedModels: [] }) },
  } as any
}

const KEYED = { id: 'keyed', provider: 'ACME_PAINT', apiKeyId: 'key-acme' }
const KEYED_NO_KEY = { id: 'keyed-no-key', provider: 'ACME_PAINT', apiKeyId: null }
const KEYLESS = { id: 'keyless', provider: 'EASEL', apiKeyId: null }
const UNKNOWN_NO_KEY = { id: 'unknown-no-key', provider: 'GONE_PAINT', apiKeyId: null }
const UNKNOWN_WITH_KEY = { id: 'unknown-with-key', provider: 'GONE_PAINT', apiKeyId: 'key-gone' }
const LEGACY_NO_KEY = { id: 'legacy-no-key', provider: 'OLD_ACME', apiKeyId: null }

const ALL = [KEYED, KEYED_NO_KEY, KEYLESS, UNKNOWN_NO_KEY, UNKNOWN_WITH_KEY, LEGACY_NO_KEY]

function reposWith(defaultProfile: (typeof ALL)[number] | null) {
  return {
    imageProfiles: {
      findById: jest.fn(async (id: string) => ALL.find((p) => p.id === id) ?? null),
      findDefault: jest.fn(async () => defaultProfile),
    },
    projects: { findById: jest.fn(async () => null) },
  }
}

beforeEach(async () => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue({ wardrobeImageSettings: {} } as never)
  await providerRegistry.initialize([
    imagePlugin('ACME_PAINT', true, ['OLD_ACME']),
    imagePlugin('EASEL', false),
  ])
})

describe('a provider that needs a key (as every bundled image provider does)', () => {
  it('passes over a profile without a key for the next candidate', async () => {
    const repos = reposWith(KEYED)
    await expect(resolveAvatarImageProfile(repos as any, { override: KEYED_NO_KEY.id })).resolves.toBe(KEYED)
    await expect(resolveWardrobeImageProfile(repos as any, KEYED_NO_KEY.id)).resolves.toBe(KEYED)
    await expect(
      resolveImageProfileForChat({ id: 'chat-1', imageProfileId: KEYED_NO_KEY.id } as any, null, repos as any),
    ).resolves.toBe(KEYED.id)
  })

  it('passes over a default without a key, answering null', async () => {
    const repos = reposWith(KEYED_NO_KEY)
    await expect(resolveAvatarImageProfile(repos as any)).resolves.toBeNull()
    await expect(resolveWardrobeImageProfile(repos as any)).resolves.toBeNull()
    await expect(resolveImageProfileForChat({ id: 'chat-1' } as any, null, repos as any)).resolves.toBeNull()
    await expect(loadInstanceDefaultImageProfileId(repos as any)).resolves.toBeNull()
  })

  it('treats a legacy name like the provider it resolves to', async () => {
    const repos = reposWith(null)
    await expect(resolveAvatarImageProfile(repos as any, { override: LEGACY_NO_KEY.id })).resolves.toBeNull()
  })

  it('takes a profile with a key without reading the key row', async () => {
    const repos = reposWith(KEYED)
    await expect(resolveAvatarImageProfile(repos as any)).resolves.toBe(KEYED)
    await expect(loadInstanceDefaultImageProfileId(repos as any)).resolves.toBe(KEYED.id)
  })
})

describe('a provider no installed plugin answers to', () => {
  it('needs a key, as before', async () => {
    const repos = reposWith(UNKNOWN_NO_KEY)
    await expect(resolveAvatarImageProfile(repos as any)).resolves.toBeNull()
    await expect(resolveWardrobeImageProfile(repos as any)).resolves.toBeNull()
    await expect(loadInstanceDefaultImageProfileId(repos as any)).resolves.toBeNull()
  })

  it('is still taken when it has a key (the call fails later, at the plugin)', async () => {
    const repos = reposWith(UNKNOWN_WITH_KEY)
    await expect(resolveAvatarImageProfile(repos as any)).resolves.toBe(UNKNOWN_WITH_KEY)
    await expect(resolveWardrobeImageProfile(repos as any)).resolves.toBe(UNKNOWN_WITH_KEY)
    await expect(resolveImageProfileForChat({ id: 'chat-1' } as any, null, repos as any)).resolves.toBe(UNKNOWN_WITH_KEY.id)
  })
})

describe('a plugin whose image provider needs no key', () => {
  it('is usable without one, at every rung', async () => {
    const repos = reposWith(KEYLESS)
    await expect(resolveAvatarImageProfile(repos as any, { override: KEYLESS.id })).resolves.toBe(KEYLESS)
    await expect(resolveAvatarImageProfile(repos as any, { chat: { imageProfileId: KEYLESS.id } })).resolves.toBe(KEYLESS)
    await expect(resolveAvatarImageProfile(repos as any)).resolves.toBe(KEYLESS)
    await expect(resolveWardrobeImageProfile(repos as any, KEYLESS.id)).resolves.toBe(KEYLESS)
    await expect(resolveWardrobeImageProfile(repos as any)).resolves.toBe(KEYLESS)
    await expect(
      resolveImageProfileForChat({ id: 'chat-1', imageProfileId: KEYLESS.id } as any, null, repos as any),
    ).resolves.toBe(KEYLESS.id)
    await expect(resolveImageProfileForChat({ id: 'chat-1' } as any, null, repos as any)).resolves.toBe(KEYLESS.id)
    await expect(loadInstanceDefaultImageProfileId(repos as any)).resolves.toBe(KEYLESS.id)
  })

  it('is taken from the wardrobe designation', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({ wardrobeImageSettings: { imageProfileId: KEYLESS.id } } as never)
    const repos = reposWith(null)
    await expect(resolveWardrobeImageProfile(repos as any)).resolves.toBe(KEYLESS)
  })
})
