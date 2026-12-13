/**
 * Image Generation API Tests (v1)
 * Tests POST /api/v1/images?action=generate
 */

import { POST } from '@/app/api/v1/images/route'
import { getServerSession } from '@/lib/auth/session'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge'
import { getInheritedTags } from '@/lib/files/tag-inheritance'
import { logLLMCall } from '@/lib/services/llm-logging.service'
import { createMockRepositoryContainer, setupAuthMocks, type MockRepositoryContainer } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

// Create mock repos before jest.mock
const mockRepos = createMockRepositoryContainer()

// Note: Mocks for next-auth, @/lib/encryption, @/lib/llm/plugin-factory, @/lib/repositories/factory,
// @/lib/file-storage/manager, and @/lib/files/tag-inheritance are defined in jest.setup.ts

const mockGetServerSession = jest.mocked(getServerSession)
const mockCreateImageProvider = jest.mocked(createImageProvider)
const mockGetRepositories = jest.mocked(getRepositories)
const mockGetRepositoriesSafe = jest.mocked(getRepositoriesSafe)
const mockWriteLanternBackground = jest.mocked(writeLanternBackgroundToMountStore)
const mockGetInheritedTags = jest.mocked(getInheritedTags)

// Helper to create a mock NextRequest with action=generate query parameter
function createMockRequest(body: any) {
  const url = new URL('http://localhost:3000/api/v1/images?action=generate')
  return {
    method: 'POST',
    json: jest.fn().mockResolvedValue(body),
    nextUrl: url,
    url: url.toString(),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as unknown as NextRequest
}

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000'

const ONE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' // 1x1 PNG

/** An image profile as the image profile repository answers it. */
function imageProfileRow(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_UUID,
    name: 'Test Image Profile',
    provider: 'OPENAI',
    modelName: 'dall-e-3',
    parameters: {},
    isDefault: false,
    isDangerousCompatible: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    apiKeyId: 'test-key-id',
    baseUrl: null,
    ...overrides,
  }
}

const TEST_KEY_ROW = {
  id: 'test-key-id',
  userId: 'test-user-id',
  provider: 'OPENAI',
  label: 'Test Key',
  key_value: 'sk-test-api-key',
  isActive: true,
  lastUsed: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

describe('POST /api/v1/images?action=generate', () => {
  let mockConnectionsRepo: any
  let mockImageProfilesRepo: any
  let mockImagesRepo: any
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>

  beforeEach(() => {
    jest.clearAllMocks()
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    // Setup getRepositories and getRepositoriesSafe to return mockRepos
    mockGetRepositories.mockReturnValue(mockRepos as never)
    mockGetRepositoriesSafe.mockResolvedValue(mockRepos as never)

    // Setup auth mocks with the user ID used by these tests
    setupAuthMocks(mockGetServerSession as unknown as Parameters<typeof setupAuthMocks>[0], mockRepos, {
      id: 'test-user-id',
      email: 'test@example.com',
      name: 'Test User',
    })

    // The key store, which the key door reads an image profile's key from.
    mockConnectionsRepo = {
      findById: jest.fn().mockResolvedValue(null),
      findApiKeyById: jest.fn().mockResolvedValue(TEST_KEY_ROW),
    }

    mockImageProfilesRepo = {
      findById: jest.fn().mockResolvedValue(null),
      findAll: jest.fn().mockResolvedValue([]),
    }

    mockImagesRepo = {
      create: jest.fn(),
      findById: jest.fn(),
      findByUserId: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    }

    // Update the mock repos with specific test repo instances
    mockRepos.connections = mockConnectionsRepo as any
    mockRepos.imageProfiles = mockImageProfilesRepo as any
    mockRepos.images = mockImagesRepo as any
    mockRepos.files = mockImagesRepo as any

    // Setup file storage and tag inheritance mocks (base mocks are in jest.setup.ts, but reset here)
    mockWriteLanternBackground.mockResolvedValue({
      storageKey: 'mount-blob:mock-lantern:mock-blob',
      mountPointId: 'mock-lantern',
      blobId: 'mock-blob',
      linkId: 'mock-link',
      relativePath: 'tool/mock.webp',
      storedMimeType: 'image/webp',
      sizeBytes: 1024,
      sha256: 'mock-sha256',
    })
    mockGetInheritedTags.mockResolvedValue([])
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  /** Arm one image profile and a provider that draws one picture; returns the provider. */
  function armImageProfile(overrides: Record<string, unknown> = {}, revisedPrompt?: string) {
    mockImageProfilesRepo.findById.mockResolvedValue(imageProfileRow(overrides))
    const provider = {
      generateImage: jest.fn().mockResolvedValue({
        images: [{ data: ONE_PNG, mimeType: 'image/png', ...(revisedPrompt ? { revisedPrompt } : {}) }],
        raw: {},
      }),
    }
    mockCreateImageProvider.mockReturnValue(provider as any)
    mockImagesRepo.create.mockImplementation(async (row: Record<string, unknown>) => ({
      id: 'test-image-id',
      userId: 'test-user-id',
      originalFilename: 'test.png',
      mimeType: 'image/png',
      size: 67,
      width: null,
      height: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      storageKey: 'users/test-user-id/images/test-image-id/test.png',
      ...row,
    }))
    return provider
  }

  it('should return 500 when session fails (should not happen in single-user mode)', async () => {
    mockGetServerSession.mockResolvedValueOnce(null)

    const request = createMockRequest({
      prompt: 'test prompt',
      profileId: VALID_UUID,
    })

    const response = await POST(request)
    expect(response.status).toBe(500)
  })

  it('should return 400 if validation fails', async () => {
    mockGetServerSession.mockResolvedValueOnce({
      user: { id: 'test-user-id', email: 'test@example.com' },
    } as any)

    const request = createMockRequest({
      prompt: '', // Empty prompt should fail validation
      profileId: VALID_UUID,
    })

    const response = await POST(request)
    expect(response.status).toBe(400)
  })

  it('should return 400 if the image profile is not found', async () => {
    const request = createMockRequest({
      prompt: 'test prompt',
      profileId: VALID_UUID,
    })

    const response = await POST(request)
    expect(response.status).toBe(400)
  })

  // #634: the dialog used to post a connection profile, whose model is a text
  // model, and the route sent that model to the image provider.
  it("draws with the image profile's model, never a connection profile's text model", async () => {
    mockConnectionsRepo.findById.mockResolvedValue({
      id: VALID_UUID,
      name: 'Parlour Chat',
      provider: 'OPENAI',
      modelName: 'gpt-4o',
      parameters: {},
      apiKeyId: 'test-key-id',
      baseUrl: null,
    })
    const provider = armImageProfile({ modelName: 'gpt-image-1' })

    const response = await POST(createMockRequest({ prompt: 'a lighthouse at dusk', profileId: VALID_UUID }))

    expect(response.status).toBe(201)
    expect(provider.generateImage).toHaveBeenCalledTimes(1)
    expect(provider.generateImage.mock.calls[0][0]).toEqual(expect.objectContaining({ model: 'gpt-image-1' }))
    expect((await response.json()).metadata.model).toBe('gpt-image-1')
  })

  it('should return 400 if provider does not support image generation', async () => {
    mockImageProfilesRepo.findById.mockResolvedValue(imageProfileRow({
      provider: 'ANTHROPIC', // Anthropic doesn't support image generation
      modelName: 'claude-3-opus',
    }))

    mockCreateImageProvider.mockImplementation(() => {
      throw new Error('ANTHROPIC does not support image generation');
    })

    const request = createMockRequest({
      prompt: 'test prompt',
      profileId: VALID_UUID,
    })

    const response = await POST(request)
    expect(response.status).toBe(400)
  })

  it('should successfully generate images', async () => {
    const mockProvider = armImageProfile({}, 'A test image')

    const request = createMockRequest({
      prompt: 'a beautiful landscape',
      profileId: VALID_UUID,
    })

    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(201)
    expect(data.data).toBeDefined()
    expect(data.data).toHaveLength(1)
    expect(data.metadata.prompt).toBe('a beautiful landscape')
    expect(data.metadata.provider).toBe('OPENAI')
    expect(mockProvider.generateImage).toHaveBeenCalled()
    expect(mockWriteLanternBackground).toHaveBeenCalled()

    // The picture's record is its link meta, written with its bytes; no
    // `files` row (refactor 4.17 Phase 8 part 2).
    expect(mockWriteLanternBackground).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({
        source: 'GENERATED',
        generationPrompt: 'a beautiful landscape',
        generationModel: 'dall-e-3',
      }),
    }))
    expect(mockRepos.files.create).not.toHaveBeenCalled()
  })

  it('should handle image generation with tags', async () => {
    armImageProfile()

    // Mock inherited tags from the character
    mockGetInheritedTags.mockResolvedValueOnce(['inherited-tag-1'])

    const request = createMockRequest({
      prompt: 'a warrior character',
      profileId: VALID_UUID,
      tags: [
        {
          tagType: 'CHARACTER',
          tagId: 'char-1',
        },
      ],
    })

    const response = await POST(request)
    const data = await response.json()

    expect(response.status).toBe(201)
    expect(data.data[0].tags).toHaveLength(1)
    expect(data.data[0].tags[0].tagType).toBe('CHARACTER')
  })

  it('should handle generation options', async () => {
    const mockProvider = armImageProfile()

    const request = createMockRequest({
      prompt: 'a test image',
      profileId: VALID_UUID,
      options: {
        size: '1024x1024',
        quality: 'hd',
        style: 'vivid',
      },
    })

    const response = await POST(request)

    expect(response.status).toBe(201)
    expect(mockProvider.generateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'a test image',
        size: '1024x1024',
        quality: 'hd',
        style: 'vivid',
      }),
      'sk-test-api-key'
    )
  })

  it('records the call in llm_logs against the image profile', async () => {
    armImageProfile()

    const response = await POST(createMockRequest({ prompt: 'a portrait', profileId: VALID_UUID }))

    expect(response.status).toBe(201)
    expect(jest.mocked(logLLMCall)).toHaveBeenCalledWith(expect.objectContaining({
      type: 'IMAGE_GENERATION',
      imageProfileId: VALID_UUID,
      modelName: 'dall-e-3',
    }))
  })

  // ---------------------------------------------------------------------
  // Bug 130 — the chat that asked for the image must be among its subjects
  // (was `linkedTo`), so every chat-scoped read (the chat file listing, the
  // chat gallery, the stale-chat collapse sweep) can see it.
  // ---------------------------------------------------------------------

  const CHAT_UUID = '11111111-2222-4333-8444-555555555555'

  function linkedToOfCreatedFile(): string[] {
    const call = mockWriteLanternBackground.mock.calls.at(-1)
    return (call?.[0] as { subjects?: string[] })?.subjects ?? []
  }

  it('links a generated image to the chat that asked for it', async () => {
    armImageProfile()

    const response = await POST(createMockRequest({
      prompt: 'a portrait',
      profileId: VALID_UUID,
      chatId: CHAT_UUID,
    }))

    expect(response.status).toBe(201)
    expect(linkedToOfCreatedFile()).toEqual([CHAT_UUID])
  })

  it('links the chat exactly once when it also arrives as a CHAT tag', async () => {
    armImageProfile()

    const response = await POST(createMockRequest({
      prompt: 'a portrait',
      profileId: VALID_UUID,
      chatId: CHAT_UUID,
      tags: [{ tagType: 'CHAT', tagId: CHAT_UUID }],
    }))

    expect(response.status).toBe(201)
    expect(linkedToOfCreatedFile()).toEqual([CHAT_UUID])
  })

  it('keeps tag ids in linkedTo alongside the chat', async () => {
    armImageProfile()

    const response = await POST(createMockRequest({
      prompt: 'a portrait',
      profileId: VALID_UUID,
      chatId: CHAT_UUID,
      tags: [{ tagType: 'CHARACTER', tagId: 'char-1' }],
    }))

    expect(response.status).toBe(201)
    expect(linkedToOfCreatedFile()).toEqual(['char-1', CHAT_UUID])
  })

  it('leaves linkedTo to the tags alone when no chat is named', async () => {
    armImageProfile()

    const response = await POST(createMockRequest({
      prompt: 'a portrait',
      profileId: VALID_UUID,
      tags: [{ tagType: 'CHARACTER', tagId: 'char-1' }],
    }))

    expect(response.status).toBe(201)
    expect(linkedToOfCreatedFile()).toEqual(['char-1'])
  })

  it('writes the picture\'s meta, moderation record included, and its subjects beside the link, and no row (refactor 4.17 Phase 8 part 2)', async () => {
    armImageProfile({}, 'A revised lighthouse')
    mockGetInheritedTags.mockResolvedValueOnce([VALID_UUID])

    const response = await POST(createMockRequest({
      prompt: 'a lighthouse at dusk',
      profileId: VALID_UUID,
      chatId: CHAT_UUID,
    }))

    expect(response.status).toBe(201)
    expect(mockWriteLanternBackground).toHaveBeenCalledTimes(1)
    const input = mockWriteLanternBackground.mock.calls[0][0] as {
      meta?: Record<string, unknown>
      subjects?: string[]
    }
    expect(mockRepos.files.create).not.toHaveBeenCalled()
    expect(input.meta).toEqual(expect.objectContaining({
      category: 'IMAGE',
      source: 'GENERATED',
      generationPrompt: 'a lighthouse at dusk',
      generationModel: 'dall-e-3',
      generationRevisedPrompt: 'A revised lighthouse',
      tags: [VALID_UUID],
    }))
    // An ordinary profile answering is the 'moderated' record.
    expect(input.meta!.generationModeration).toBe('moderated')
    expect(input.subjects).toEqual([CHAT_UUID])
  })

  it('answers the provider\'s own sentence when the provider fails (#630)', async () => {
    mockImageProfilesRepo.findById.mockResolvedValue(imageProfileRow())
    mockCreateImageProvider.mockReturnValue({
      generateImage: jest.fn().mockRejectedValue(new Error('The model dall-e-0 has been retired')),
    } as any)

    const response = await POST(createMockRequest({ prompt: 'a lighthouse at dusk', profileId: VALID_UUID }))

    expect(response.status).toBe(502)
    expect((await response.json()).error).toBe('Image generation failed: The model dall-e-0 has been retired')
    expect(mockRepos.files.create).not.toHaveBeenCalled()
  })
})
