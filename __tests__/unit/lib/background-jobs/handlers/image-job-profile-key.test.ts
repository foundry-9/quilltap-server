/**
 * The story-background and character-avatar jobs and the profile's API key
 * (profile-kernel spec §5.8).
 *
 * For a provider that needs a key — every bundled image provider — each job
 * does what it always did: a profile without a key, or with a key whose row
 * is gone or empty, is skipped with a warning and no error; a provider no
 * installed plugin answers to gets past the key step (and fails later, at the
 * plugin). A plugin whose image provider needs no key gets past the key step
 * without one.
 *
 * "Past the key step" is observed as the job's next read, which is made to
 * throw a marker so the test stops there.
 */

import { handleStoryBackgroundGeneration } from '@/lib/background-jobs/handlers/story-background'
import { handleCharacterAvatarGeneration } from '@/lib/background-jobs/handlers/character-avatar'
import { getRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
// The real registry, filled with made-up plugins below.
import { providerRegistry } from '@/lib/plugins/provider-registry'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

const PAST_KEY_STEP = 'marker: past the key step'

function imagePlugin(providerName: string, requiresApiKey: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey, requiresBaseUrl: false },
    image: { createProvider: () => ({ supportedModels: [] }) },
  } as any
}

function wire(profile: { provider: string; apiKeyId: string | null }, keyRow: { key_value: string; label?: string; isActive?: boolean } | null) {
  const findApiKeyById = jest.fn(async () => keyRow)
  jest.mocked(getRepositories).mockReturnValue({
    chats: {
      findById: jest.fn(async () => ({ id: 'chat-1', projectId: null, participants: [], messageCount: 0 })),
      getEquippedOutfitForCharacter: jest.fn(async () => { throw new Error(PAST_KEY_STEP) }),
    },
    characters: {
      // The avatar job reads its character before the key; the story job after.
      findById: jest.fn(async (id: string) => {
        if (id === 'avatar-char') return { id, name: 'Wren Halloway' }
        throw new Error(PAST_KEY_STEP)
      }),
    },
    imageProfiles: {
      findById: jest.fn(async () => ({ id: 'profile-1', name: 'Studio', modelName: 'paint-1', ...profile })),
    },
    connections: { findApiKeyById },
  } as never)
  return { findApiKeyById }
}

const storyJob = () => handleStoryBackgroundGeneration({
  id: 'job-1',
  payload: { chatId: 'chat-1', imageProfileId: 'profile-1', characterIds: ['story-char'] },
} as any)

const avatarJob = () => handleCharacterAvatarGeneration({
  id: 'job-2',
  payload: { chatId: 'chat-1', characterId: 'avatar-char', imageProfileId: 'profile-1' },
} as any)

const warnings = () => jest.mocked(logger.warn).mock.calls.map((call) => call[0])

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([imagePlugin('ACME_PAINT', true), imagePlugin('EASEL', false)])
})

describe.each([
  ['story background', storyJob, '[StoryBackground] Image profile has no API key, skipping generation', '[StoryBackground] API key not found or invalid, skipping generation'],
  ['character avatar', avatarJob, '[CharacterAvatar] Image profile has no API key, skipping', '[CharacterAvatar] API key not found or invalid, skipping'],
])('the %s job', (_name, run, noKeyWarning, missingKeyWarning) => {
  it('skips a profile without a key (provider needs one), warning', async () => {
    const { findApiKeyById } = wire({ provider: 'ACME_PAINT', apiKeyId: null }, null)
    await expect(run()).resolves.toBeUndefined()
    expect(warnings()).toContain(noKeyWarning)
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('skips a profile whose key row is gone or empty, warning', async () => {
    for (const row of [null, { key_value: '' }]) {
      jest.mocked(logger.warn).mockClear()
      wire({ provider: 'ACME_PAINT', apiKeyId: 'key-1' }, row)
      await expect(run()).resolves.toBeUndefined()
      expect(warnings()).toContain(missingKeyWarning)
    }
  })

  it('skips a profile whose key is switched off, and the warning names it', async () => {
    wire({ provider: 'ACME_PAINT', apiKeyId: 'key-1' }, { key_value: 'sk-invented-3', label: 'Work account', isActive: false })
    await expect(run()).resolves.toBeUndefined()
    expect(JSON.stringify(jest.mocked(logger.warn).mock.calls)).toContain(String.raw`The API key \"Work account\" is switched off.`)
  })

  it('skips a profile without a key whose provider no plugin answers to', async () => {
    wire({ provider: 'GONE_PAINT', apiKeyId: null }, null)
    await expect(run()).resolves.toBeUndefined()
    expect(warnings()).toContain(noKeyWarning)
  })

  it('gets past the key step with a stored key, whatever the provider', async () => {
    for (const provider of ['ACME_PAINT', 'GONE_PAINT']) {
      wire({ provider, apiKeyId: 'key-1' }, { key_value: 'sk-invented-3' })
      await expect(run()).rejects.toThrow(PAST_KEY_STEP)
    }
  })

  it('gets past the key step without a key when the provider needs none', async () => {
    const { findApiKeyById } = wire({ provider: 'EASEL', apiKeyId: null }, null)
    await expect(run()).rejects.toThrow(PAST_KEY_STEP)
    expect(findApiKeyById).not.toHaveBeenCalled()
  })
})
