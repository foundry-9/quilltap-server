/**
 * Regression test for the SHA-256 recorded by the story-background generation
 * handler.
 *
 * The row must carry the hash of the bytes the store kept — the bridge's
 * reported `sha256` — not the raw provider bytes, and not the handler's own
 * WebP conversion either: the bridge may re-encode again, and a row hashing
 * bytes that exist nowhere matches no vault copy (the stale-chat sweep deleted
 * a default avatar that way). `createGeneratedFileRow` reads the hash from
 * `StoredImageBytes`, so no handler can pass another.
 *
 * The handler is driven with NO participant characters and NO recent messages so
 * the appearance-resolution and scene-derivation branches collapse to nulls,
 * and with dangerous-content scanning OFF, leaving the straight
 * craft → generate → convert → hash → save path into the Lantern Backgrounds
 * mount. Mock style matches the other handler suites: subject imports first,
 * bare jest.mock() factories, behaviour wired in beforeEach.
 */

import { createHash } from 'node:crypto'
import { handleStoryBackgroundGeneration } from '@/lib/background-jobs/handlers/story-background'
import { getRepositories } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { convertToWebP } from '@/lib/files/webp-conversion'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { getCheapLLMProvider } from '@/lib/llm/cheap-llm'
import {
  craftStoryBackgroundPrompt,
  deriveSceneContext,
  extractRoomConversation,
} from '@/lib/memory/cheap-llm-tasks'
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge'
import { postLanternImageNotification } from '@/lib/services/lantern-notifications/writer'

jest.mock('@/lib/logger', () => {
  const makeLogger = () => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(),
}))
jest.mock('@/lib/concierge/chat-override', () => ({
  shouldUseUncensoredRoute: jest.fn(),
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
}))
jest.mock('@/lib/wardrobe/resolve-equipped', () => ({
  resolveEquippedOutfitForCharacter: jest.fn(),
}))
jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  postLanternImageNotification: jest.fn().mockResolvedValue(undefined),
}))

const USER = 'user-1'
const CHAT_ID = 'chat-1'

const RAW_PROVIDER_BYTES = Buffer.from('raw png bytes from provider')
const CONVERTED_WEBP_BYTES = Buffer.from('converted webp bytes — different from raw')
// What the bridge reports having kept: it may re-encode after the handler's
// own conversion, so this differs from either buffer's hash.
const STORED_SHA = 'b'.repeat(64)

const filesCreate = jest.fn()

const mockGetRepositories = jest.mocked(getRepositories)
const mockCreateImageProvider = jest.mocked(createImageProvider)
const mockConvertToWebP = jest.mocked(convertToWebP)
const mockResolveDanger = jest.mocked(resolveConciergeSettings)
const mockShouldUseUncensoredRoute = jest.mocked(shouldUseUncensoredRoute)
const mockGetCheapLLM = jest.mocked(getCheapLLMProvider)
const mockCraftPrompt = jest.mocked(craftStoryBackgroundPrompt)
const mockExtractConversation = jest.mocked(extractRoomConversation)
const mockDeriveScene = jest.mocked(deriveSceneContext)
const mockWriteLantern = jest.mocked(writeLanternBackgroundToMountStore)

function makeJob() {
  return {
    id: 'job-1',
    userId: USER,
    payload: {
      chatId: CHAT_ID,
      characterIds: [], // no participants → appearance/enumeration branches collapse
      imageProfileId: 'profile-1',
      sceneContext: 'a misty harbor at dawn',
      projectId: null, // → routes into the Lantern Backgrounds mount
    },
  } as any
}

beforeEach(() => {
  jest.clearAllMocks()

  filesCreate.mockResolvedValue({ id: 'file-1' })

  mockGetRepositories.mockReturnValue({
    chats: {
      findById: jest.fn().mockResolvedValue({
        id: CHAT_ID,
        projectId: null,
        title: 'The Harbor',
        sceneState: null,
        messageCount: 0,
        contextSummary: null,
      }),
      getMessages: jest.fn().mockResolvedValue([]),
      getEquippedOutfitForCharacter: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(undefined),
    },
    characters: {
      findById: jest.fn().mockResolvedValue(null),
      findAll: jest.fn().mockResolvedValue([]),
    },
    imageProfiles: {
      findById: jest.fn().mockResolvedValue({
        id: 'profile-1',
        apiKeyId: 'key-1',
        modelName: 'image-model',
        provider: 'openai',
        name: 'Default Image Profile',
        parameters: {},
      }),
    },
    connections: {
      findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-test' }),
      findAll: jest.fn().mockResolvedValue([
        { id: 'p1', isDefault: true, provider: 'openai', modelName: 'm' },
      ]),
    },
    files: {
      create: filesCreate,
    },
  } as any)

  mockResolveDanger.mockReturnValue({ onDuty: false, state: 'moderated', failoverAllowed: false, routeDirect: false, preScreen: { enabled: false, threshold: 0.7, scanTextChat: false, scanImagePrompts: false, scanImageGeneration: false, customClassificationPrompt: null }, summaryClassification: false, autoSwitchAfterRefusals: 0, desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: null }, display: { mode: 'SHOW', showWarningBadges: false }, newChatsStartAs: 'moderated', source: 'off-duty' } as any)
  mockShouldUseUncensoredRoute.mockReturnValue(false)
  mockGetCheapLLM.mockReturnValue({
    provider: 'openai', modelName: 'm', connectionProfileId: 'p1', isLocal: false,
  } as any)
  mockExtractConversation.mockReturnValue([])
  mockDeriveScene.mockResolvedValue(null as any)
  mockCraftPrompt.mockResolvedValue({ success: true, result: 'a luminous misty harbor at dawn' } as any)

  mockCreateImageProvider.mockReturnValue({
    generateImage: jest.fn().mockResolvedValue({
      images: [
        { b64Json: RAW_PROVIDER_BYTES.toString('base64'), mimeType: 'image/png', revisedPrompt: null },
      ],
    }),
  } as any)

  mockConvertToWebP.mockResolvedValue({
    buffer: CONVERTED_WEBP_BYTES,
    mimeType: 'image/webp',
    filename: 'story_background.webp',
    wasConverted: true,
  } as any)

  mockWriteLantern.mockResolvedValue({
    storageKey: 'mount-blob:mock-lantern:blob-1',
    mountPointId: 'mock-lantern',
    blobId: 'blob-1',
    linkId: 'link-1',
    relativePath: 'generated/story.webp',
    storedMimeType: 'image/webp',
    sizeBytes: CONVERTED_WEBP_BYTES.length,
    sha256: STORED_SHA,
  } as any)
})

describe('story-background handler — sha256 of stored bytes', () => {
  it('records the sha256 the store reported, not the raw or handler-converted bytes', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(filesCreate).toHaveBeenCalledTimes(1)
    const arg = filesCreate.mock.calls[0][0] as { sha256: string; source: string; category: string }

    const expectedConverted = createHash('sha256').update(new Uint8Array(CONVERTED_WEBP_BYTES)).digest('hex')
    const rawHash = createHash('sha256').update(new Uint8Array(RAW_PROVIDER_BYTES)).digest('hex')

    expect(arg.sha256).toBe(STORED_SHA)
    expect(arg.sha256).not.toBe(expectedConverted)
    expect(arg.sha256).not.toBe(rawHash)
    expect(arg.source).toBe('GENERATED')
    expect(arg.category).toBe('IMAGE')
  })

  it('hands the converted bytes to the Lantern mount writer', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(mockWriteLantern).toHaveBeenCalledTimes(1)
    const arg = mockWriteLantern.mock.calls[0][0] as { content: Buffer }
    expect(Buffer.compare(arg.content, CONVERTED_WEBP_BYTES)).toBe(0)
  })

  it('binds the link the store write created as the chat\'s backdrop, and the notice carries it', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    const [created, options] = filesCreate.mock.calls[0] as [Record<string, unknown>, { id: string }]
    expect(created.mountLinkId).toBe('link-1')
    expect(options.id).not.toBe('link-1')
    const repos = jest.mocked(getRepositories)() as any
    // The chat binds the bridge's link id, never the `files` row id
    // (refactor 4.17, Phase 3).
    expect(repos.chats.update).toHaveBeenCalledWith(CHAT_ID, expect.objectContaining({ storyBackgroundImageId: 'link-1' }))
    expect(repos.chats.update).not.toHaveBeenCalledWith(CHAT_ID, expect.objectContaining({ storyBackgroundImageId: options.id }))
    expect(jest.mocked(postLanternImageNotification)).toHaveBeenCalledWith(expect.objectContaining({ linkId: 'link-1' }))
  })
})

describe('story-background handler — orientation + measured dimensions', () => {
  it('stores the measured dimensions from the converted buffer, not a hard-coded landscape size', async () => {
    mockConvertToWebP.mockResolvedValue({
      buffer: CONVERTED_WEBP_BYTES,
      mimeType: 'image/webp',
      filename: 'story_background.webp',
      wasConverted: true,
      width: 1280,
      height: 720,
    } as any)

    await handleStoryBackgroundGeneration(makeJob())

    const arg = filesCreate.mock.calls[0][0] as { width: number | null; height: number | null }
    expect(arg.width).toBe(1280)
    expect(arg.height).toBe(720)
    // The old hard-coded 1792x1024 must be gone.
    expect(arg.width).not.toBe(1792)
  })

  it('requests landscape orientation (no hard-coded size) and appends the landscape hint when the provider is unknown to the registry', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    const providerInstance = mockCreateImageProvider.mock.results[0].value as { generateImage: jest.Mock }
    const genArg = providerInstance.generateImage.mock.calls[0][0] as { prompt: string; size?: string }

    // No registry plugin in the unit env → host fallback (prompt hint, no size).
    expect(genArg.size).toBeUndefined()
    expect(genArg.prompt).toMatch(/landscape/i)
  })
})

describe('story-background handler — link meta beside the link (refactor 4.17 Phase 7)', () => {
  const expectedMeta = (width: number, height: number) => expect.objectContaining({
    category: 'IMAGE',
    source: 'GENERATED',
    width,
    height,
    generationPrompt: expect.any(String),
    generationModel: 'image-model',
  })

  beforeEach(() => {
    mockConvertToWebP.mockResolvedValue({
      buffer: CONVERTED_WEBP_BYTES,
      mimeType: 'image/webp',
      filename: 'story_background.webp',
      wasConverted: true,
      width: 1280,
      height: 720,
    } as any)
  })

  it('passes the Lantern writer the picture\'s meta and the chat and its characters as subjects', async () => {
    const job = makeJob()
    job.payload.characterIds = ['char-a', 'char-b']

    await handleStoryBackgroundGeneration(job)

    expect(mockWriteLantern).toHaveBeenCalledTimes(1)
    const arg = mockWriteLantern.mock.calls[0][0] as { meta?: Record<string, unknown>; subjects?: string[] }
    const row = filesCreate.mock.calls[0][0] as Record<string, unknown>
    expect(arg.meta).toEqual(expectedMeta(1280, 720))
    expect(arg.meta).toHaveProperty('generationModeration')
    expect(arg.meta!.generationModeration).toEqual(row.generationModeration ?? null)
    expect(arg.meta!.generationPrompt).toBe(row.generationPrompt)
    expect(arg.subjects).toEqual([CHAT_ID, 'char-a', 'char-b'])
    expect(row.linkedTo).toEqual(arg.subjects)
  })

  it('passes the project store upload the same meta and subjects when the chat is in a project', async () => {
    const { fileStorageManager } = jest.requireMock('@/lib/file-storage/manager') as {
      fileStorageManager: { uploadFile: jest.Mock }
    }
    fileStorageManager.uploadFile.mockResolvedValueOnce({
      storageKey: 'mount-blob:project-store:blob-2',
      mountPointId: 'project-store',
      blobId: 'blob-2',
      linkId: 'link-2',
      relativePath: 'story-backgrounds/story.webp',
      storedMimeType: 'image/webp',
      sizeBytes: CONVERTED_WEBP_BYTES.length,
      sha256: STORED_SHA,
    })
    const repos = mockGetRepositories() as any
    repos.projects = { findById: jest.fn().mockResolvedValue(null), update: jest.fn() }
    const job = makeJob()
    job.payload.projectId = 'project-1'

    await handleStoryBackgroundGeneration(job)

    expect(mockWriteLantern).not.toHaveBeenCalled()
    expect(fileStorageManager.uploadFile).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1',
      meta: expectedMeta(1280, 720),
      subjects: [CHAT_ID],
    }))
  })
})
