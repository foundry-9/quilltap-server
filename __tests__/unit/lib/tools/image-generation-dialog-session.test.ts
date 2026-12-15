/**
 * The image tool as the Generate Image dialog calls it (#592–#595):
 *
 * - `fileForChat: false` stores the pictures unfiled — no chat subject, no
 *   Lantern notice — until the user keeps them (#593);
 * - `parameterOverrides` lay the dialog's options over the profile's for this
 *   call only, and the profile's own shape is not squared over (#592);
 * - every call reports its stages and how long it took, and a failure answers
 *   its record: stage, kind, the provider's words (#595);
 * - `useScene` builds the picture through the story background's builder,
 *   with the prompt as the brief and its placeholders pinning figures (#594).
 *
 * Every name and id here is invented.
 */

import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'
import { getRepositories } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { resolvePlaceholders } from '@/lib/image-gen/prompt-expansion'
import { postLanternImageNotification } from '@/lib/services/lantern-notifications/writer'
import { nameOfSeatNow } from '@/lib/chat/speaker-names'
import { prepareScenePicture } from '@/lib/services/scene-picture/prepare'
import { buildImageGenParams } from '@/lib/image-gen/params-builder'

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
jest.mock('@/lib/services/scene-picture/prepare', () => ({ prepareScenePicture: jest.fn() }))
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

const repos = () => jest.mocked(getRepositories).mock.results[0]?.value ?? (getRepositories as jest.Mock)()

describe('the dialog\'s pictures are not filed for the chat until kept (#593)', () => {
  it('fileForChat false: stored with no chat subject, and no Lantern notice', async () => {
    const result = await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, userRequested: true, fileForChat: false },
    )

    expect(result.success).toBe(true)
    expect(postLanternImageNotification).not.toHaveBeenCalled()
    const written = jest.requireMock('@/lib/file-storage/lantern-store-bridge').writeLanternBackgroundToMountStore.mock.calls[0][0]
    expect(written.subjects).toEqual([])
  })

  it('by default the chat still files the picture, as a character\'s call does', async () => {
    await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID },
    )
    const written = jest.requireMock('@/lib/file-storage/lantern-store-bridge').writeLanternBackgroundToMountStore.mock.calls[0][0]
    expect(written.subjects).toEqual([CHAT_ID])
    expect(postLanternImageNotification).toHaveBeenCalledTimes(1)
  })
})

describe('the dialog\'s options for one picture (#592)', () => {
  it('lays the overrides over the profile\'s parameters for the call, leaving the stored profile alone', async () => {
    const stored = { ...HOUSE, parameters: { size: '1024x1024', quality: 'standard', loras: [{ source: 'x' }] } }
    repos().imageProfiles.findById.mockResolvedValue(stored)

    const result = await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      {
        userId: USER,
        profileId: HOUSE.id,
        userRequested: true,
        parameterOverrides: { quality: 'hd', size: '1792x1024', background: 'transparent', loras: [] },
      },
    )

    expect(result.success).toBe(true)
    const built = jest.mocked(buildImageGenParams).mock.calls[0][0]
    expect(built.profile.parameters).toEqual({
      size: '1792x1024',
      quality: 'hd',
      background: 'transparent',
      // The adapters are the profile's own; an override never touches them.
      loras: [{ source: 'x' }],
    })
    // The size the dialog showed is the one painted: not squared over.
    expect(built.orientation).toBeUndefined()
    expect(stored.parameters).toEqual({ size: '1024x1024', quality: 'standard', loras: [{ source: 'x' }] })
  })

  it('a null override clears a stored option for this call', async () => {
    repos().imageProfiles.findById.mockResolvedValue({ ...HOUSE, parameters: { style: 'vivid', size: '1024x1024' } })

    await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, userRequested: true, parameterOverrides: { style: null } },
    )

    expect(jest.mocked(buildImageGenParams).mock.calls[0][0].profile.parameters).toEqual({ size: '1024x1024' })
  })

  it('a character\'s call with no size is still squared, whatever the profile says (bug 149 unchanged)', async () => {
    repos().imageProfiles.findById.mockResolvedValue({ ...HOUSE, parameters: { size: '1792x1024' } })

    await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, callingParticipantId: SEAT },
    )

    expect(jest.mocked(buildImageGenParams).mock.calls[0][0].orientation).toBe('square')
  })
})

describe('the attempt record (#595)', () => {
  it('reports each stage as it is entered, and how long the call took', async () => {
    const stages: string[] = []
    const result = await executeImageGenerationTool(
      { prompt: '{{me}} by the window' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, callingParticipantId: SEAT, userRequested: true, onStage: (s) => stages.push(s) },
    )

    expect(result.success).toBe(true)
    expect(stages).toEqual(['preparing', 'expanding', 'crafting', 'painting', 'saving'])
    expect(typeof result.durationMs).toBe('number')
    expect(result.profileName).toBe('House Painter')
  })

  it('a provider that rejects the request: the stage, the kind and the provider\'s own words', async () => {
    jest.mocked(createImageProvider).mockImplementation(() => ({
      generateImage: jest.fn(async () => {
        throw Object.assign(new Error('Invalid size for this model'), { status: 400 })
      }),
    }) as never)

    const result = await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, userRequested: true },
    )

    expect(result.success).toBe(false)
    expect(result.failure).toMatchObject({
      stage: 'painting',
      kind: 'rejected-request',
      detail: 'Invalid size for this model',
      profilesTried: 1,
    })
    expect(result.failure!.summary).toMatch(/rejected the request/)
    expect(typeof result.failure!.durationMs).toBe('number')
    expect(result.profileName).toBe('House Painter')
  })

  it('a call that times out before the provider answers says so', async () => {
    jest.mocked(createImageProvider).mockImplementation(() => ({
      generateImage: jest.fn(async () => {
        throw Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' })
      }),
    }) as never)

    const result = await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, userRequested: true },
    )

    expect(result.failure).toMatchObject({ stage: 'painting', kind: 'timeout', detail: 'Request timed out.' })
  })

  it('a refusal before anything is thrown still carries a record: no usable key', async () => {
    // The profile names a key whose row is gone.
    repos().connections.findApiKeyById.mockResolvedValue(null)

    const result = await executeImageGenerationTool(
      { prompt: 'a bowl of fruit' },
      { userId: USER, profileId: HOUSE.id, userRequested: true },
    )

    expect(result.success).toBe(false)
    expect(result.code).toBe('NO_API_KEY')
    expect(result.failure).toMatchObject({ stage: 'preparing', kind: 'no-key' })
  })
})

describe('"Use the scene" (#594)', () => {
  const plan = {
    firstPrompt: 'Two figures at a lit window, seen from the garden at dusk',
    primaryImageProfile: HOUSE,
    primaryImageKey: 'sk-key-house',
    conciergePolicy: {
      failoverAllowed: false,
      routeDirect: false,
      state: 'moderated',
      source: 'global',
      preScreen: { enabled: false, scanImagePrompts: false, scanImageGeneration: false },
      desk: { imageProfileId: null, imagePromptProfileId: null },
    },
    forcedUnderstudy: null,
    isDangerousChat: false,
    hasUncensoredImageProvider: false,
    promptWasConcealed: true,
    promptFor: jest.fn(async () => 'Two figures at a lit window, seen from the garden at dusk'),
  }

  beforeEach(() => {
    repos().chats.findById.mockResolvedValue({
      id: CHAT_ID,
      title: 'The Glasshouse',
      participants: [
        { id: SEAT, type: 'CHARACTER', characterId: 'char-marguerite', controlledBy: 'user', status: 'active' },
        { id: 'seat-osric', type: 'CHARACTER', characterId: 'char-osric', controlledBy: 'llm', status: 'active' },
        { id: 'seat-gone', type: 'CHARACTER', characterId: 'char-gone', controlledBy: 'llm', status: 'removed' },
      ],
    })
    jest.mocked(prepareScenePicture).mockImplementation((async (input: { onCrafting?: () => void }) => {
      input.onCrafting?.()
      return { ok: true, plan }
    }) as never)
    jest.mocked(resolvePlaceholders).mockResolvedValue([
      { placeholder: '{{Ilse}}', name: 'Ilse', entityId: 'char-ilse', type: 'character', outward: { name: 'Ilse' } } as never,
    ])
  })

  it('hands the scene builder the prompt as the brief, the present cast and the pinned figure', async () => {
    const stages: string[] = []
    const result = await executeImageGenerationTool(
      { prompt: 'the two of them and {{Ilse}} at the window, seen from outside, at dusk' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, callingParticipantId: SEAT, userRequested: true, useScene: true, fileForChat: false, onStage: (s) => stages.push(s) },
    )

    expect(result.success).toBe(true)
    const input = jest.mocked(prepareScenePicture).mock.calls[0][0]
    expect(input.brief).toBe('the two of them and Ilse at the window, seen from outside, at dusk')
    expect(input.briefFigures).toEqual(['Ilse'])
    // Present seats, never a removed one, and the pinned character.
    expect(input.characterIds).toEqual(['char-marguerite', 'char-osric', 'char-ilse'])
    expect(result.expandedPrompt).toBe(plan.firstPrompt)
    expect(stages).toEqual(['preparing', 'reading-scene', 'crafting', 'painting', 'saving'])
    // An ordinary picture from the dialog: unfiled, and no tool-path classifier ran.
    expect(postLanternImageNotification).not.toHaveBeenCalled()
    expect(jest.requireMock('@/lib/services/dangerous-content/gatekeeper.service').classifyContent).not.toHaveBeenCalled()
  })

  it('no prompt from the scene: a no-prompt failure, nothing painted', async () => {
    jest.mocked(prepareScenePicture).mockResolvedValue({ ok: false, reason: 'craft-declined' } as never)

    const result = await executeImageGenerationTool(
      { prompt: 'at the window' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT_ID, userRequested: true, useScene: true },
    )

    expect(result.success).toBe(false)
    expect(result.code).toBe('NO_PROMPT')
    expect(result.failure).toMatchObject({ stage: 'reading-scene', kind: 'no-prompt' })
    expect(jest.mocked(buildImageGenParams)).not.toHaveBeenCalled()
  })

  it('without a chat there is no scene', async () => {
    const result = await executeImageGenerationTool(
      { prompt: 'at the window' },
      { userId: USER, profileId: HOUSE.id, userRequested: true, useScene: true },
    )

    expect(result.code).toBe('NO_SCENE')
    expect(result.failure).toMatchObject({ kind: 'invalid-request' })
    expect(prepareScenePicture).not.toHaveBeenCalled()
  })
})
