/**
 * Who the Lantern's notice credits for a picture (#591): a character's
 * `generate_image` call names that character's seat; a picture the user asks
 * for directly (the Generate Image dialog) names the storyteller, even though
 * the dialog passes the user's own seat so `{{me}}` is the user's character.
 */

import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { getRepositories } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { resolvePlaceholders } from '@/lib/image-gen/prompt-expansion'
import { postLanternImageNotification } from '@/lib/services/lantern-notifications/writer'
import { nameOfSeatNow } from '@/lib/chat/speaker-names'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/plugins/provider-registry', () => ({ getImageProviderConstraints: jest.fn(() => null) }))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))
jest.mock('@/lib/llm/cheap-llm-user-selection', () => ({
  resolveCheapLLMSelectionForUser: jest.fn(),
  selectCheapLLMFromProfiles: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({ classifyContent: jest.fn() }))
jest.mock('@/lib/image-gen/params-builder', () => ({
  buildImageGenParams: jest.fn(),
  resolveProfileLoras: jest.fn(),
}))
jest.mock('@/lib/image-gen/appearance-resolution', () => ({
  equippedWardrobeItemsForAppearance: jest.fn(),
  resolveCharacterAppearances: jest.fn(),
  sanitizeAppearancesIfNeeded: jest.fn(),
}))
jest.mock('@/lib/image-gen/aesthetic', () => ({
  resolveAesthetic: jest.fn(),
  resolveDepictionGuidelines: jest.fn(),
  getProjectOfficialMountPointId: jest.fn(),
}))
jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({ resolveProjectMountPointIdsForChat: jest.fn() }))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  craftImagePrompt: jest.fn(),
  extractRoomConversation: jest.fn(),
}))
jest.mock('@/lib/image-gen/prompt-expansion', () => ({
  ...jest.requireActual('@/lib/image-gen/prompt-expansion'),
  resolvePlaceholders: jest.fn(),
}))
jest.mock('@/lib/file-storage/lantern-store-bridge', () => ({
  getLanternBackgroundsStore: jest.fn(),
  writeLanternBackgroundToMountStore: jest.fn(),
}))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/files/tag-inheritance', () => ({ getInheritedTags: jest.fn() }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn() }))
jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  postLanternImageNotification: jest.fn(),
  readLanternImageAlert: jest.fn(async () => true),
}))
jest.mock('@/lib/services/concierge-notifications/writer', () => ({ postConciergeRefusalAnnouncement: jest.fn() }))
jest.mock('@/lib/atlas/image-reference', () => ({
  ...jest.requireActual('@/lib/atlas/image-reference'),
  loadImageAtlasView: jest.fn(),
}))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  nameOfSeatNow: jest.fn(),
}))

const USER = 'user-1'
const CHAT_ID = '22222222-2222-4222-8222-222222222222'
const SEAT = 'seat-marguerite'
const HOUSE = {
  id: '11111111-1111-4111-8111-111111111111', userId: USER, name: 'House Painter',
  provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image', apiKeyId: 'key-house',
  isDangerousCompatible: false, parameters: {},
}
const CHEAP = { selection: { provider: 'OPENAI', modelName: 'cheap', connectionProfileId: 'cheap-1', isLocal: false } }

function notice() {
  const calls = jest.mocked(postLanternImageNotification).mock.calls
  expect(calls).toHaveLength(1)
  return calls[0][0].kind
}

beforeEach(() => {
  jest.clearAllMocks()
  const mocked = <T>(fn: T) => fn as unknown as jest.Mock
  mocked(getRepositories).mockReturnValue({
    imageProfiles: { findById: jest.fn(async () => HOUSE), findAll: jest.fn(async () => [HOUSE]) },
    connections: {
      findApiKeyById: jest.fn(async (id: string) => ({ id, key_value: `sk-${id}` })),
      findAll: jest.fn(async () => [{ id: 'cheap-1', provider: 'OPENAI', modelName: 'cheap' }]),
    },
    chatSettings: { findByUserId: jest.fn(async () => null) },
    chats: {
      findById: jest.fn(async () => ({
        id: CHAT_ID,
        participants: [{ id: SEAT, type: 'CHARACTER', characterId: 'char-marguerite', controlledBy: 'user', status: 'active' }],
      })),
      getMessages: jest.fn(async () => []),
    },
    characters: { findById: jest.fn(async () => ({ id: 'char-marguerite', name: 'Marguerite' })), findAll: jest.fn(async () => []) },
    files: { create: jest.fn(async (e: Record<string, unknown>, opts: { id: string }) => ({ ...e, id: opts.id })) },
  })
  mocked(createImageProvider).mockImplementation(() => ({
    generateImage: jest.fn(async () => ({ images: [{ b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png' }] })),
  }))
  const cheapSelection = jest.requireMock('@/lib/llm/cheap-llm-user-selection')
  cheapSelection.resolveCheapLLMSelectionForUser.mockResolvedValue(CHEAP)
  cheapSelection.selectCheapLLMFromProfiles.mockReturnValue(CHEAP)
  jest.requireMock('@/lib/services/dangerous-content/gatekeeper.service').classifyContent
    .mockResolvedValue({ isDangerous: false, score: 0, categories: [] })
  const params = jest.requireMock('@/lib/image-gen/params-builder')
  params.buildImageGenParams.mockImplementation(({ prompt }: { prompt: string }) => ({ params: { prompt, n: 1 } }))
  params.resolveProfileLoras.mockReturnValue({ triggerPhrase: null })
  const appearance = jest.requireMock('@/lib/image-gen/appearance-resolution')
  appearance.equippedWardrobeItemsForAppearance.mockResolvedValue(undefined)
  appearance.resolveCharacterAppearances.mockResolvedValue({ appearances: [], llmResolved: false })
  appearance.sanitizeAppearancesIfNeeded.mockImplementation(async (a: unknown) => a)
  const aesthetic = jest.requireMock('@/lib/image-gen/aesthetic')
  aesthetic.resolveAesthetic.mockResolvedValue(null)
  aesthetic.resolveDepictionGuidelines.mockResolvedValue([])
  aesthetic.getProjectOfficialMountPointId.mockResolvedValue(null)
  jest.requireMock('@/lib/mount-index/tiered-mount-pool').resolveProjectMountPointIdsForChat.mockResolvedValue([])
  const tasks = jest.requireMock('@/lib/memory/cheap-llm-tasks')
  tasks.craftImagePrompt.mockResolvedValue({ success: false, error: 'down' })
  tasks.extractRoomConversation.mockReturnValue([])
  mocked(resolvePlaceholders).mockResolvedValue([
    { placeholder: '{{me}}', name: 'me', entityId: 'char-marguerite', type: 'character', descriptions: ['a tall woman'] },
  ])
  const bridge = jest.requireMock('@/lib/file-storage/lantern-store-bridge')
  bridge.getLanternBackgroundsStore.mockResolvedValue({ mountPointId: 'lantern' })
  bridge.writeLanternBackgroundToMountStore.mockResolvedValue({
    storageKey: 'mount-blob:lantern:b1', storedMimeType: 'image/webp', sizeBytes: 4, linkId: 'link-1',
  })
  jest.requireMock('@/lib/files/webp-conversion').convertToWebP.mockResolvedValue({
    buffer: Buffer.from('webp'), mimeType: 'image/webp', filename: 'generated.webp', width: 512, height: 512,
  })
  jest.requireMock('@/lib/files/tag-inheritance').getInheritedTags.mockResolvedValue([])
  jest.requireMock('@/lib/services/llm-logging.service').logLLMCall.mockResolvedValue(undefined)
  mocked(postLanternImageNotification).mockResolvedValue(undefined)
  jest.requireMock('@/lib/services/concierge-notifications/writer').postConciergeRefusalAnnouncement.mockResolvedValue(null)
  jest.requireMock('@/lib/atlas/image-reference').loadImageAtlasView.mockResolvedValue({ entries: [], shadowedCount: 0 })
  mocked(nameOfSeatNow).mockResolvedValue('Marguerite')
})

describe('who the Lantern credits for a picture', () => {
  it('a character\'s tool call credits that character\'s seat', async () => {
    const result = await executeImageGenerationTool(
      { prompt: '{{me}} by the window' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, callingParticipantId: SEAT },
    )

    expect(result.success).toBe(true)
    expect(notice()).toEqual({ kind: 'character-image', requesterName: 'Marguerite' })
  })

  it('the user\'s own request credits the storyteller, and {{me}} is still read from the user\'s seat', async () => {
    const result = await executeImageGenerationTool(
      { prompt: '{{me}} by the window' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, callingParticipantId: SEAT, userRequested: true },
    )

    expect(result.success).toBe(true)
    expect(notice()).toEqual({ kind: 'character-image', requesterName: 'the storyteller' })
    for (const call of jest.mocked(resolvePlaceholders).mock.calls) {
      expect(call[2]).toBe(SEAT)
    }
    expect(jest.mocked(resolvePlaceholders).mock.calls.length).toBeGreaterThan(0)
  })

  it('a request with no caller credits the storyteller, as before', async () => {
    const result = await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID },
    )

    expect(result.success).toBe(true)
    expect(notice()).toEqual({ kind: 'character-image', requesterName: 'the storyteller' })
  })
})
