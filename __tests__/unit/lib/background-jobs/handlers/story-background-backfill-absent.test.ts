/**
 * Step 9b back-fill: absent participants must not be enumerated back into the frame.
 *
 * The scan exists so an image provider does not invent an appearance for a
 * character the crafter named but was never given. Its candidate pool is "every
 * workspace character who is not a payload participant" — and since the payload
 * now carries only *present* participants, an absent one lands squarely in that
 * pool. Without this exclusion the back-fill would hand the provider a portrait
 * of someone who had just been deliberately kept out of the scene.
 *
 * Scaffolding mirrors story-background-uncensored-target.test.ts: subject import
 * first, bare jest.mock() factories, behaviour wired in beforeEach.
 */

import { handleStoryBackgroundGeneration } from '@/lib/background-jobs/handlers/story-background'
import { getRepositories } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { convertToWebP } from '@/lib/files/webp-conversion'
import { resolveConciergeSettings } from '@/lib/services/dangerous-content/resolver.service'
import { shouldUseUncensoredRoute } from '@/lib/services/dangerous-content/chat-override'
import { getCheapLLMProvider, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm'
import {
  craftStoryBackgroundPrompt,
  deriveSceneContext,
  extractRoomConversation,
} from '@/lib/memory/cheap-llm-tasks'
import { resolveUncensoredImageUnderstudy } from '@/lib/services/dangerous-content/understudy'
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge'
import {
  resolveCharacterAppearances,
  sanitizeAppearancesIfNeeded,
} from '@/lib/image-gen/appearance-resolution'

jest.mock('@/lib/logger', () => {
  const makeLogger = () => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/services/dangerous-content/resolver.service', () => ({
  resolveConciergeSettings: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/chat-override', () => ({
  shouldUseUncensoredRoute: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/understudy', () => ({
  isUncensoredImageProfile: jest.requireActual('@/lib/services/dangerous-content/understudy').isUncensoredImageProfile,
  resolveUncensoredImageUnderstudy: jest.fn(),
  resolveUncensoredTextUnderstudy: jest.fn(),
}))
jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeRefusalAnnouncement: jest.fn().mockResolvedValue(null),
}))
jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(),
  resolveUncensoredCheapLLMSelection: jest.fn(),
  buildCheapLLMConfig: jest.fn(() => ({})),
  DEFAULT_CHEAP_LLM_CONFIG: {},
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  CONCEALMENT_MARKER: 'Undressed in this scene; depict with cinematic concealment.',
  craftStoryBackgroundPrompt: jest.fn(),
  deriveSceneContext: jest.fn(),
  extractRoomConversation: jest.fn(),
}))
jest.mock('@/lib/image-gen/appearance-resolution', () => ({
  resolveCharacterAppearances: jest.fn(),
  sanitizeAppearancesIfNeeded: jest.fn(),
  equippedWardrobeItemsForAppearance: jest.fn().mockResolvedValue(undefined),
  // Pure; the enumeration fallbacks render through it.
  sceneDescriptionParts: jest.requireActual('@/lib/image-gen/appearance-resolution').sceneDescriptionParts,
}))
jest.mock('@/lib/wardrobe/resolve-equipped', () => ({
  resolveEquippedOutfitForCharacter: jest.fn(),
}))
jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  postLanternImageNotification: jest.fn().mockResolvedValue(undefined),
}))

const USER = 'user-1'
const CHAT_ID = 'chat-1'
const WEBP_BYTES = Buffer.from('converted webp bytes')

/** The crafter names all three, but was only handed the one present character. */
const CRAFTED_PROMPT =
  'A rainswept quay at dusk. Alice waits by the bollards while Bertram hangs back ' +
  'beneath the awning and Mrs Gregson watches from the customs house.'

const mockGetRepositories = jest.mocked(getRepositories)
const mockCreateImageProvider = jest.mocked(createImageProvider)
const mockConvertToWebP = jest.mocked(convertToWebP)
const mockResolveDanger = jest.mocked(resolveConciergeSettings)
const mockShouldUseUncensoredRoute = jest.mocked(shouldUseUncensoredRoute)
const mockGetCheapLLM = jest.mocked(getCheapLLMProvider)
const mockResolveUncensoredCheap = jest.mocked(resolveUncensoredCheapLLMSelection)
const mockCraftPrompt = jest.mocked(craftStoryBackgroundPrompt)
const mockExtractConversation = jest.mocked(extractRoomConversation)
const mockDeriveScene = jest.mocked(deriveSceneContext)
const mockResolveReroute = jest.mocked(resolveUncensoredImageUnderstudy)
const mockWriteLantern = jest.mocked(writeLanternBackgroundToMountStore)
const mockResolveAppearances = jest.mocked(resolveCharacterAppearances)
const mockSanitizeAppearances = jest.mocked(sanitizeAppearancesIfNeeded)

const SELECTION = {
  provider: 'openai', modelName: 'm', connectionProfileId: 'p1', isLocal: false,
} as never

const character = (id: string, name: string) => ({
  id,
  name,
  pronouns: null,
  physicalDescription: { mediumPrompt: `${name}, painted in oils` },
})

/** Alice is present, Bertram is absent from this chat, Mrs Gregson is unaffiliated. */
const ALICE = character('char-alice', 'Alice')
const BERTRAM = character('char-bertram', 'Bertram')
const GREGSON = character('char-gregson', 'Mrs Gregson')

function makeJob() {
  return {
    id: 'job-1',
    userId: USER,
    payload: {
      chatId: CHAT_ID,
      characterIds: [ALICE.id],
      imageProfileId: 'profile-1',
      sceneContext: 'the quay at dusk',
      projectId: null,
    },
  } as never
}

/** The prompt actually handed to the image provider. */
function generatedPrompt(): string {
  const provider = mockCreateImageProvider.mock.results[
    mockCreateImageProvider.mock.results.length - 1
  ].value as { generateImage: jest.Mock }
  return provider.generateImage.mock.calls[0][0].prompt as string
}

beforeEach(() => {
  jest.clearAllMocks()

  mockGetRepositories.mockReturnValue({
    chats: {
      findById: jest.fn().mockResolvedValue({
        id: CHAT_ID, projectId: null, title: 'The Quay at Dusk',
        sceneState: null, messageCount: 0, contextSummary: null,
        participants: [
          { id: 'p-1', type: 'CHARACTER', characterId: ALICE.id, status: 'active' },
          { id: 'p-2', type: 'CHARACTER', characterId: BERTRAM.id, status: 'absent' },
        ],
      }),
      getMessages: jest.fn().mockResolvedValue([]),
      getEquippedOutfitForCharacter: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(undefined),
    },
    characters: {
      findById: jest.fn().mockResolvedValue(ALICE),
      findByUserId: jest.fn().mockResolvedValue([ALICE, BERTRAM, GREGSON]),
    },
    imageProfiles: {
      findById: jest.fn().mockResolvedValue({
        id: 'profile-1', apiKeyId: 'key-1', modelName: 'image-model',
        provider: 'openai', name: 'Default Image Profile', parameters: {},
      }),
    },
    connections: {
      findApiKeyByIdAndUserId: jest.fn().mockResolvedValue({ key_value: 'sk-test' }),
      findByUserId: jest.fn().mockResolvedValue([
        { id: 'p1', isDefault: true, provider: 'openai', modelName: 'm' },
      ]),
    },
    chatSettings: { findForInstance: jest.fn().mockResolvedValue(null) },
    files: { create: jest.fn().mockResolvedValue({ id: 'file-1' }) },
  } as never)

  mockResolveDanger.mockReturnValue({ onDuty: false, state: 'moderated', failoverAllowed: false, routeDirect: false, preScreen: { enabled: false, threshold: 0.7, scanTextChat: false, scanImagePrompts: false, scanImageGeneration: false, customClassificationPrompt: null }, summaryClassification: false, autoSwitchAfterRefusals: 0, desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: null }, display: { mode: 'SHOW', showWarningBadges: false }, newChatsStartAs: 'moderated', source: 'off-duty' } as never)
  mockShouldUseUncensoredRoute.mockReturnValue(false)
  mockGetCheapLLM.mockReturnValue(SELECTION)
  mockResolveUncensoredCheap.mockReturnValue(SELECTION)
  mockExtractConversation.mockReturnValue([])
  mockDeriveScene.mockResolvedValue(null as never)
  mockCraftPrompt.mockResolvedValue({ success: true, result: CRAFTED_PROMPT } as never)
  mockResolveReroute.mockResolvedValue(null as never)

  // Only the present participant is resolved — the payload carries just Alice.
  const appearances = [{
    characterId: ALICE.id,
    characterName: ALICE.name,
    physicalDescription: 'a woman in a rain-darkened coat',
    clothingDescription: null,
  }]
  mockResolveAppearances.mockResolvedValue(appearances as never)
  mockSanitizeAppearances.mockResolvedValue(appearances as never)

  mockCreateImageProvider.mockImplementation(() => ({
    generateImage: jest.fn().mockResolvedValue({
      images: [{ b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png', revisedPrompt: null }],
    }),
  }) as never)

  mockConvertToWebP.mockResolvedValue({
    buffer: WEBP_BYTES, mimeType: 'image/webp',
    filename: 'story_background.webp', wasConverted: true,
  } as never)

  mockWriteLantern.mockResolvedValue({
    storageKey: 'mount-blob:mock-lantern:blob-1', mountPointId: 'mock-lantern',
    blobId: 'blob-1', relativePath: 'generated/story.webp',
    storedMimeType: 'image/webp', sizeBytes: WEBP_BYTES.length, sha256: 'unused',
  } as never)
})

describe('story-background back-fill — absent participants', () => {
  it('does not enumerate a character who is an absent participant of this chat', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).not.toMatch(/Bertram:/)
  })

  it('still enumerates a named character unaffiliated with the chat', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).toMatch(/Mrs Gregson: /)
  })

  it('leaves the present participant to the crafter, without a portrait sidecard', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).not.toMatch(/Alice:/)
  })
})

describe('story-background back-fill — whose name it is', () => {
  // The back-fill asks the name roster, as every other reader of names does:
  // a longer name is read whole, and a name is matched whatever its letters.
  function withWorkspace(...extra: Array<ReturnType<typeof character>>) {
    const repos = mockGetRepositories() as unknown as { characters: { findByUserId: jest.Mock } }
    repos.characters.findByUserId.mockResolvedValue([ALICE, BERTRAM, GREGSON, ...extra])
  }

  it('does not summon a character whose name is part of a longer one in the prompt', async () => {
    withWorkspace(character('char-gregson-jr', 'Gregson'))
    mockCraftPrompt.mockResolvedValue({ success: true, result: 'Alice waits on the quay for Mrs Gregson.' } as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).toMatch(/Mrs Gregson: /)
    expect(generatedPrompt()).not.toMatch(/\. Gregson: /)
  })

  it('does not summon an absent character who shares the first name of someone depicted', async () => {
    withWorkspace(character('char-al', 'Al'), character('char-alice-b', 'Alice Blue'))
    mockCraftPrompt.mockResolvedValue({ success: true, result: 'Alice waits on the quay.' } as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).not.toMatch(/Alice Blue: /)
    expect(generatedPrompt()).not.toMatch(/Al: /)
  })

  it('finds a name that ends in a letter outside ASCII', async () => {
    withWorkspace(character('char-renee', 'Renée'))
    mockCraftPrompt.mockResolvedValue({ success: true, result: 'Alice waits on the quay with Renée.' } as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).toMatch(/Renée: /)
  })
})

describe('story-background — the room cast', () => {
  it('resolves the present seat from its room view, keyed by the real character', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    const inputs = mockResolveAppearances.mock.calls[0][0]
    expect(inputs).toEqual([{
      characterId: ALICE.id,
      characterName: 'Alice',
      physicalDescription: ALICE.physicalDescription,
      equippedWardrobeItems: undefined,
    }])
    const crafted = mockCraftPrompt.mock.calls[0][0] as { characters: Array<{ name: string; description: string }> }
    expect(crafted.characters).toEqual([
      { name: 'Alice', description: 'Alice, painted in oils' },
    ])
  })

  it('back-fills an unaffiliated character byte for byte as before', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(generatedPrompt()).toContain(
      `${CRAFTED_PROMPT} Mrs Gregson: Mrs Gregson, painted in oils.`,
    )
  })
})
