/**
 * Profile usability (profile-kernel spec §5.8): the pure questions
 * (`profileNeedsKey`, `isProfileUsable`) and the server's key resolution
 * (`resolveProfileApiKey`, `isStoredProfileUsable`), which reads the provider
 * catalogue — here the real registry, filled with made-up plugins.
 */

import { isProfileUsable, profileNeedsKey } from '@/lib/profiles/usability'
import { isStoredProfileUsable, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key'
import { providerRegistry } from '@/lib/plugins/provider-registry'

const needsKey = { configRequirements: { requiresApiKey: true } }
const keyless = { configRequirements: { requiresApiKey: false } }
const courierRule = { keyless: (profile: { transport?: string }) => profile.transport === 'courier' }

describe('profileNeedsKey', () => {
  it("follows the provider's requiresApiKey", () => {
    expect(profileNeedsKey({}, needsKey)).toBe(true)
    expect(profileNeedsKey({}, keyless)).toBe(false)
  })

  it('needs a key when the facts are unknown', () => {
    expect(profileNeedsKey({}, null)).toBe(true)
    expect(profileNeedsKey({}, undefined)).toBe(true)
    expect(profileNeedsKey({}, {})).toBe(true)
  })

  it("lets the kind's keyless rule win", () => {
    expect(profileNeedsKey({ transport: 'courier' }, needsKey, courierRule)).toBe(false)
    expect(profileNeedsKey({ transport: 'api' }, needsKey, courierRule)).toBe(true)
  })
})

describe('isProfileUsable', () => {
  it('a profile with a key is usable whatever the facts say', () => {
    expect(isProfileUsable({ apiKeyId: 'k' }, needsKey)).toBe(true)
    expect(isProfileUsable({ apiKeyId: 'k' }, null)).toBe(true)
  })

  it('a profile without a key is usable only when it needs none', () => {
    expect(isProfileUsable({ apiKeyId: null }, needsKey)).toBe(false)
    expect(isProfileUsable({ apiKeyId: null }, null)).toBe(false)
    expect(isProfileUsable({}, keyless)).toBe(true)
  })
})

describe('the server half', () => {
  function plugin(providerName: string, requiresApiKey: boolean, legacyNames: string[] = []) {
    return {
      metadata: { providerName, displayName: providerName, legacyNames },
      config: { requiresApiKey, requiresBaseUrl: false },
      image: { createProvider: () => ({ supportedModels: [] }) },
    } as any
  }

  const repos = (row: { key_value?: string | null } | null) => ({
    connections: { findApiKeyById: jest.fn(async () => row) },
  })

  beforeEach(async () => {
    await providerRegistry.initialize([plugin('ACME_PAINT', true, ['OLD_ACME']), plugin('EASEL', false)])
  })

  it('isStoredProfileUsable reads the catalogue for a profile without a key', () => {
    expect(isStoredProfileUsable({ provider: 'ACME_PAINT', apiKeyId: null })).toBe(false)
    expect(isStoredProfileUsable({ provider: 'OLD_ACME', apiKeyId: null })).toBe(false)
    expect(isStoredProfileUsable({ provider: 'EASEL', apiKeyId: null })).toBe(true)
    expect(isStoredProfileUsable({ provider: 'GONE_PAINT', apiKeyId: null })).toBe(false)
    expect(isStoredProfileUsable({ provider: 'GONE_PAINT', apiKeyId: 'k' })).toBe(true)
    expect(isStoredProfileUsable({ apiKeyId: null })).toBe(false)
  })

  it('resolveProfileApiKey sends a stored key whatever the provider', async () => {
    for (const provider of ['ACME_PAINT', 'EASEL', 'GONE_PAINT']) {
      await expect(resolveProfileApiKey(repos({ key_value: 'sk-invented-8' }), { provider, apiKeyId: 'k' }))
        .resolves.toEqual({ ok: true, apiKey: 'sk-invented-8' })
    }
  })

  it('resolveProfileApiKey fails as key-missing for a gone or empty key row', async () => {
    for (const row of [null, { key_value: '' }, { key_value: null }]) {
      await expect(resolveProfileApiKey(repos(row), { provider: 'ACME_PAINT', apiKeyId: 'k' }))
        .resolves.toEqual({ ok: false, reason: 'key-missing' })
    }
  })

  it("resolveProfileApiKey fails as no-key without a key unless the provider needs none, which gets ''", async () => {
    const r = repos(null)
    await expect(resolveProfileApiKey(r, { provider: 'ACME_PAINT', apiKeyId: null })).resolves.toEqual({ ok: false, reason: 'no-key' })
    await expect(resolveProfileApiKey(r, { provider: 'GONE_PAINT', apiKeyId: null })).resolves.toEqual({ ok: false, reason: 'no-key' })
    await expect(resolveProfileApiKey(r, { provider: 'EASEL', apiKeyId: null })).resolves.toEqual({ ok: true, apiKey: '' })
    await expect(resolveProfileApiKey(r, { provider: 'ACME_PAINT', apiKeyId: null, transport: 'courier' }, courierRule))
      .resolves.toEqual({ ok: true, apiKey: '' })
    expect(r.connections.findApiKeyById).not.toHaveBeenCalled()
  })
})
