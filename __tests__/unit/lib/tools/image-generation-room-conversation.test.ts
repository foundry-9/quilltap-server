/**
 * generate_image's appearance resolution reads what the room heard (4.16 bug
 * hunt C2): the picture posts to the room, so a whisper, a Staff note to one
 * seat, an inform record or a tool row never reaches the appearance model.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/plugins/provider-registry', () => ({ getImageProviderConstraints: jest.fn(() => null) }))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))
jest.mock('@/lib/llm/cheap-llm-user-selection', () => ({
  resolveCheapLLMSelectionForUser: jest.fn(async () => ({
    selection: { provider: 'OPENAI', modelName: 'cheap', connectionProfileId: 'cheap-1', isLocal: false },
  })),
  selectCheapLLMFromProfiles: jest.fn(() => ({
    selection: { provider: 'OPENAI', modelName: 'cheap', connectionProfileId: 'cheap-1', isLocal: false },
  })),
}))
jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({
  // Every prompt the pre-screen sees is flagged.
  classifyContent: jest.fn(async () => ({ isDangerous: false, score: 0, categories: [] })),
}))
jest.mock('@/lib/image-gen/params-builder', () => ({
  buildImageGenParams: jest.fn(({ prompt }: { prompt: string }) => ({ params: { prompt, n: 1 } })),
  resolveProfileLoras: jest.fn(() => ({ triggerPhrase: null })),
}))
jest.mock('@/lib/image-gen/appearance-resolution', () => ({
  equippedWardrobeItemsForAppearance: jest.fn(async () => undefined),
  resolveCharacterAppearances: jest.fn(async () => ({
    appearances: [{
      characterId: 'char-1', characterName: 'Amy', physicalDescription: 'a young woman',
      clothingDescription: 'nothing at all',
      clothingSource: 'narrative', wasSanitized: false,
    }],
    llmResolved: true,
  })),
  sanitizeAppearancesIfNeeded: jest.fn(async (a: unknown) => a),
}))
jest.mock('@/lib/image-gen/aesthetic', () => ({
  resolveAesthetic: jest.fn(async () => null),
  resolveDepictionGuidelines: jest.fn(async () => []),
  getProjectOfficialMountPointId: jest.fn(async () => null),
}))
jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({
  resolveProjectMountPointIdsForChat: jest.fn(async () => []),
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  craftImagePrompt: jest.fn(async () => ({ success: false, error: 'down' })),
  extractRoomConversation: jest.requireActual('@/lib/memory/cheap-llm-tasks/chat-tasks').extractRoomConversation,
}))
jest.mock('@/lib/image-gen/prompt-expansion', () => ({
  ...jest.requireActual('@/lib/image-gen/prompt-expansion'),
  resolvePlaceholders: jest.fn(async () => [
    { placeholder: '{{Amy}}', name: 'Amy', entityId: 'char-1', type: 'character', descriptions: ['a young woman'] },
  ]),
}))
jest.mock('@/lib/file-storage/lantern-store-bridge', () => ({
  getLanternBackgroundsStore: jest.fn(async () => ({ mountPointId: 'lantern' })),
  writeLanternBackgroundToMountStore: jest.fn(async () => ({
    storageKey: 'mount-blob:lantern:b1', storedMimeType: 'image/webp', sizeBytes: 4,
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

jest.mock('@/lib/atlas/image-reference', () => ({
  ...jest.requireActual('@/lib/atlas/image-reference'),
  loadImageAtlasView: jest.fn(async () => ({ entries: [], shadowedCount: 0 })),
}))

import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { getRepositories } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { resolveCharacterAppearances } from '@/lib/image-gen/appearance-resolution'

const USER = 'user-1'
const CHAT_ID = '22222222-2222-4222-8222-222222222222'
const HOUSE = {
  id: '11111111-1111-4111-8111-111111111111', userId: USER, name: 'House Painter',
  provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image', apiKeyId: 'key-house',
  isDangerousCompatible: false, parameters: {},
}

const AT = '2026-12-02T10:00:00.000Z'
const EVENTS = [
  { id: 'm1', type: 'message', role: 'USER', content: 'Amy enters in a red coat.', participantId: 's-user', createdAt: AT },
  { id: 'm2', type: 'message', role: 'ASSISTANT', content: 'WHISPERED-she-wears-nothing', participantId: 's-amy', targetParticipantIds: ['s-bea'], createdAt: AT },
  { id: 'm3', type: 'message', role: 'TOOL', content: '{"toolName":"search","result":"TOOL-ROW"}', participantId: 's-amy', createdAt: AT },
  { id: 'm4', type: 'message', role: 'ASSISTANT', content: 'Amy smiles.', participantId: 's-amy', createdAt: AT },
]

function wire() {
  ;(getRepositories as jest.Mock).mockReturnValue({
    imageProfiles: { findById: jest.fn(async () => HOUSE), findAll: jest.fn(async () => [HOUSE]) },
    connections: {
      findApiKeyById: jest.fn(async (id: string) => ({ id, key_value: `sk-${id}` })),
      findAll: jest.fn(async () => [{ id: 'cheap-1', provider: 'OPENAI', modelName: 'cheap' }]),
    },
    chatSettings: { findByUserId: jest.fn(async () => null) },
    chats: { findById: jest.fn(async () => ({ id: CHAT_ID, participants: [] })), getMessages: jest.fn(async () => EVENTS) },
    characters: { findById: jest.fn(async () => null), findAll: jest.fn(async () => []) },
    files: { create: jest.fn(async (e: Record<string, unknown>, opts: { id: string }) => ({ ...e, id: opts.id })) },
  })
  const painter = {
    generateImage: jest.fn(async () => ({ images: [{ b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png' }] })),
  }
  ;(createImageProvider as jest.Mock).mockImplementation(() => painter)
}

beforeEach(() => jest.clearAllMocks())

it('hands the appearance model the room conversation only, with each line\'s seat and time', async () => {
  wire()
  await executeImageGenerationTool({ prompt: '{{Amy}} by the window' }, { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID })

  expect(resolveCharacterAppearances).toHaveBeenCalledTimes(1)
  const lines = (resolveCharacterAppearances as jest.Mock).mock.calls[0][1] as Array<{ content: string; participantId?: string; createdAt?: string }>
  const text = lines.map(l => l.content).join('\n')
  expect(text).not.toContain('WHISPERED')
  expect(text).not.toContain('TOOL-ROW')
  expect(text).toContain('Amy enters in a red coat.')
  expect(text).toContain('Amy smiles.')
  expect(lines.find(l => l.content === 'Amy smiles.')).toMatchObject({ participantId: 's-amy', createdAt: AT })
})
