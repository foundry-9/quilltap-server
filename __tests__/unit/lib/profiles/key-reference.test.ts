/**
 * @jest-environment node
 *
 * `checkProfileKeyReference` (lib/profiles/key-reference.ts): the one check
 * every profile kind makes of the API key a save names. The key must be
 * stored, and saved for the profile's provider; a legacy provider name and
 * the name it resolves to are one provider, as at the provider door.
 */

import {
  checkProfileKeyReference,
  KEY_NOT_FOUND_MESSAGE,
  KEY_PROVIDER_MISMATCH_MESSAGE,
} from '@/lib/profiles/key-reference'
import { providerRegistry } from '@/lib/plugins/provider-registry'

const findApiKeyById = jest.fn()
const repos = { connections: { findApiKeyById } } as never

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([
    { metadata: { providerName: 'GOOGLE', displayName: 'Google', legacyNames: ['GOOGLE_IMAGEN'] }, config: {} } as never,
    { metadata: { providerName: 'OPENAI', displayName: 'OpenAI' }, config: {} } as never,
  ])
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

describe('checkProfileKeyReference', () => {
  it('passes a save that names no key, without reading the key store', async () => {
    await expect(checkProfileKeyReference(repos, null, 'OPENAI')).resolves.toBeNull()
    await expect(checkProfileKeyReference(repos, undefined, 'OPENAI')).resolves.toBeNull()
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('refuses a key that is not stored', async () => {
    findApiKeyById.mockResolvedValue(null)
    await expect(checkProfileKeyReference(repos, 'missing', 'OPENAI')).resolves.toEqual({
      status: 404, message: KEY_NOT_FOUND_MESSAGE,
    })
  })

  it('passes a key saved for the profile\'s provider', async () => {
    findApiKeyById.mockResolvedValue({ provider: 'OPENAI' })
    await expect(checkProfileKeyReference(repos, 'k1', 'OPENAI')).resolves.toBeNull()
  })

  it('refuses a key saved for another provider', async () => {
    findApiKeyById.mockResolvedValue({ provider: 'OPENAI' })
    await expect(checkProfileKeyReference(repos, 'k1', 'GOOGLE')).resolves.toEqual({
      status: 400, message: KEY_PROVIDER_MISMATCH_MESSAGE,
    })
  })

  it('passes a key saved under the current name for a profile that carries the legacy name', async () => {
    // An image profile saved before the provider was renamed keeps `GOOGLE_IMAGEN`.
    findApiKeyById.mockResolvedValue({ provider: 'GOOGLE' })
    await expect(checkProfileKeyReference(repos, 'k2', 'GOOGLE_IMAGEN')).resolves.toBeNull()
  })

  it('passes a key saved under the legacy name for a profile that carries the current name', async () => {
    findApiKeyById.mockResolvedValue({ provider: 'GOOGLE_IMAGEN' })
    await expect(checkProfileKeyReference(repos, 'k3', 'GOOGLE')).resolves.toBeNull()
  })

  it('still refuses another provider\'s key for a profile that carries a legacy name', async () => {
    findApiKeyById.mockResolvedValue({ provider: 'OPENAI' })
    await expect(checkProfileKeyReference(repos, 'k1', 'GOOGLE_IMAGEN')).resolves.toEqual({
      status: 400, message: KEY_PROVIDER_MISMATCH_MESSAGE,
    })
  })
})
