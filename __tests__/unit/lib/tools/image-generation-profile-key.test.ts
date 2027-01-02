/**
 * The `generate_image` tool and the profile's API key (profile-kernel spec §5.8).
 *
 * For a provider that needs a key — every bundled image provider — the tool
 * answers as it always has: no key on the profile, or a key whose row is gone
 * or empty, is "No API key configured"; a provider no installed plugin
 * answers to gets past the key and stops at "Unknown provider". A plugin
 * whose image provider needs no key draws without one and is handed `''`.
 */

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))
jest.mock('@/lib/llm/cheap-llm-user-selection', () => ({
  resolveCheapLLMSelectionForUser: jest.fn(async () => ({ selection: null })),
  selectCheapLLMFromProfiles: jest.fn(() => null),
}))
jest.mock('@/lib/image-gen/params-builder', () => ({
  buildImageGenParams: jest.fn(({ prompt }: { prompt: string }) => ({ params: { prompt, n: 1 } })),
  resolveProfileLoras: jest.fn(() => ({ triggerPhrase: null })),
}))
jest.mock('@/lib/image-gen/appearance-resolution', () => ({
  equippedWardrobeItemsForAppearance: jest.fn(async () => undefined),
  resolveCharacterAppearances: jest.fn(async () => ({ appearances: [], llmResolved: false })),
  sanitizeAppearancesIfNeeded: jest.fn(async (a: unknown) => a),
}))
jest.mock('@/lib/image-gen/aesthetic', () => ({
  resolveAesthetic: jest.fn(async () => null),
  resolveDepictionGuidelines: jest.fn(async () => []),
  getProjectOfficialMountPointId: jest.fn(async () => null),
}))
jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({
  resolveProjectMountPointIdsForChat: jest.fn(async () => ({ mountPointIds: [], unread: [] })),
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({ craftImagePrompt: jest.fn() }))
jest.mock('@/lib/file-storage/lantern-store-bridge', () => ({
  getLanternBackgroundsStore: jest.fn(async () => ({ mountPointId: 'lantern' })),
  guardLanternStore: async () => undefined,
  writeLanternBackgroundToMountStore: jest.fn(async () => ({
    storageKey: 'mount-blob:lantern:b1', storedMimeType: 'image/webp', sizeBytes: 4, linkId: 'link-b1',
  })),
}))
jest.mock('@/lib/files/webp-conversion', () => ({
  convertToWebP: jest.fn(async () => ({
    buffer: Buffer.from('webp'), mimeType: 'image/webp', filename: 'generated.webp', width: 512, height: 512,
  })),
}))
jest.mock('@/lib/files/tag-inheritance', () => ({ getInheritedTags: jest.fn(async () => []) }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(async () => undefined) }))
jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  postLanternImageNotification: jest.fn(async () => undefined),
  readLanternImageAlert: jest.fn(async () => true),
}))
jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeRefusalAnnouncement: jest.fn(async () => null),
}))

import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { fakeRepositories } from '../../../helpers/fake-repositories'
import { readError } from '../../../helpers/sqlite-fault'
// The real registry, filled with made-up plugins below.
import { providerRegistry } from '@/lib/plugins/provider-registry'

const USER = 'user-1'
const PROFILE_ID = '33333333-3333-4333-8333-333333333333'

function imagePlugin(providerName: string, requiresApiKey: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey, requiresBaseUrl: false },
    image: { createProvider: () => ({ supportedModels: [] }) },
  } as any
}

function wire(profile: Record<string, unknown>, keyRow: { key_value: string; label?: string; isActive?: boolean } | null) {
  const findApiKeyById = jest.fn(async () => keyRow)
  jest.mocked(getInstanceSettings).mockResolvedValue({
    conciergeSettings: { enabled: false, preScreen: { enabled: false } },
  } as never)
  jest.mocked(getRepositories).mockReturnValue({
    imageProfiles: {
      findById: jest.fn(async (id: string) => (id === PROFILE_ID ? profile : null)),
      findAll: jest.fn(async () => [profile]),
    },
    connections: { findApiKeyById, findAll: jest.fn(async () => []) },
    chats: { findById: jest.fn(async () => null), getMessages: jest.fn(async () => []) },
    characters: { findById: jest.fn(async () => null) },
  } as never)
  const painter = {
    generateImage: jest.fn(async (_params: unknown, _apiKey: string) => ({
      images: [{ b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png' }],
    })),
  }
  jest.mocked(createImageProvider).mockImplementation(((provider: string) => {
    if (provider === 'GONE_PAINT') throw new Error(`Image provider ${provider} not found`)
    return painter
  }) as never)
  return { painter, findApiKeyById }
}

function profileFor(provider: string, apiKeyId: string | null) {
  return {
    id: PROFILE_ID, userId: USER, name: 'Studio', provider, modelName: 'paint-1',
    apiKeyId, isDangerousCompatible: false, parameters: {},
  }
}

const run = () => executeImageGenerationTool({ prompt: 'a lighthouse at dusk' }, { userId: USER, profileId: PROFILE_ID })

beforeEach(async () => {
  jest.clearAllMocks()
  jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
  await providerRegistry.initialize([imagePlugin('ACME_PAINT', true), imagePlugin('EASEL', false)])
})

describe('a provider that needs a key', () => {
  it('answers "No API key configured" for a profile without a key', async () => {
    const { painter, findApiKeyById } = wire(profileFor('ACME_PAINT', null), null)
    const result = await run()
    expect(result).toMatchObject({
      success: false,
      error: 'No API key configured',
      message: 'Image profile "Studio" does not have a valid API key configured',
    })
    expect(findApiKeyById).not.toHaveBeenCalled()
    expect(painter.generateImage).not.toHaveBeenCalled()
  })

  it('answers the same for a key whose row is gone or empty', async () => {
    for (const row of [null, { key_value: '' }]) {
      const { painter } = wire(profileFor('ACME_PAINT', 'key-1'), row)
      const result = await run()
      expect(result).toMatchObject({ success: false, error: 'No API key configured' })
      expect(painter.generateImage).not.toHaveBeenCalled()
    }
  })

  it('draws nothing with a key that is switched off, and names it', async () => {
    const { painter } = wire(profileFor('ACME_PAINT', 'key-1'), { key_value: 'sk-invented-1', label: 'Work account', isActive: false })
    await expect(run()).resolves.toMatchObject({ success: false, message: expect.stringContaining('The API key "Work account" is switched off.') })
    expect(painter.generateImage).not.toHaveBeenCalled()
  })

  it('draws with the stored key', async () => {
    const { painter } = wire(profileFor('ACME_PAINT', 'key-1'), { key_value: 'sk-invented-1' })
    const result = await run()
    expect(result.success).toBe(true)
    expect(painter.generateImage).toHaveBeenCalledWith(expect.anything(), 'sk-invented-1')
  })
})

it('draws nothing when the settings that say who may paint it cannot be read (S1.P15)', async () => {
  const { painter } = wire(profileFor('ACME_PAINT', 'key-1'), { key_value: 'sk-invented-1' })
  jest.mocked(getInstanceSettings).mockRejectedValue(readError('instance_settings'))
  await expect(run()).resolves.toMatchObject({ success: false, code: 'UNKNOWN_ERROR' })
  expect(painter.generateImage).not.toHaveBeenCalled()
})

it('draws nothing, and sends the prompt to no model, while the background model in the settings is damaged (S1.P15)', async () => {
  const { painter } = wire(profileFor('ACME_PAINT', 'key-1'), { key_value: 'sk-invented-1' })
  const sound = await getInstanceSettings()
  jest.mocked(getInstanceSettings).mockImplementation((async (options?: { require?: string[] }) => {
    if (options?.require?.includes('cheapLLMSettings')) throw new InvalidSettingError('cheapLLMSettings', 40, ['strategy'])
    return sound
  }) as never)
  await expect(run()).resolves.toMatchObject({ success: false })
  expect(painter.generateImage).not.toHaveBeenCalled()
})

it('draws nothing for a chat that cannot be read, which may be Locked (S1.P15)', async () => {
  const { painter } = wire(profileFor('ACME_PAINT', 'key-1'), { key_value: 'sk-invented-1' })
  const fake = fakeRepositories()
  fake.failReads('chats', 'findById')
  Object.assign(getRepositories(), { chats: fake.container.chats })
  // The strict scope: a repository whose reads throw, as they all will.
  const result = await withStrictRepositoryFailures(() => executeImageGenerationTool(
    { prompt: 'a lighthouse at dusk' }, { userId: USER, profileId: PROFILE_ID, chatId: 'chat-1' },
  ))
  expect(result).toMatchObject({ success: false })
  expect(painter.generateImage).not.toHaveBeenCalled()
})

describe('a provider no installed plugin answers to', () => {
  it('without a key: "No API key configured", as before', async () => {
    wire(profileFor('GONE_PAINT', null), null)
    await expect(run()).resolves.toMatchObject({ success: false, error: 'No API key configured' })
  })

  it('with a key: gets past the key and stops at "Unknown provider"', async () => {
    wire(profileFor('GONE_PAINT', 'key-1'), { key_value: 'sk-invented-2' })
    await expect(run()).resolves.toMatchObject({
      success: false,
      error: 'Unknown provider',
      message: 'Image provider "GONE_PAINT" is not supported',
    })
  })
})

describe('a plugin whose image provider needs no key', () => {
  it('draws without a key and is handed an empty key', async () => {
    const { painter, findApiKeyById } = wire(profileFor('EASEL', null), null)
    const result = await run()
    expect(result.success).toBe(true)
    expect(findApiKeyById).not.toHaveBeenCalled()
    expect(painter.generateImage).toHaveBeenCalledWith(expect.anything(), '')
  })

  it('calls initializePlugins once before createImageProvider when the plugin loader is not initialized (#1464)', async () => {
    const { painter } = wire(profileFor('EASEL', null), null)
    const order: string[] = []
    jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
    jest.mocked(initializePlugins).mockImplementationOnce(async () => {
      order.push('initializePlugins')
      jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
      return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
    })
    jest.mocked(createImageProvider).mockImplementationOnce((() => {
      order.push('createImageProvider')
      return painter
    }) as never)

    await run()

    expect(initializePlugins).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['initializePlugins', 'createImageProvider'])
  })
})
