/**
 * POST /api/v1/images?action=generate draws from an IMAGE profile (#634).
 *
 * The Generate with AI dialog's route takes `profileId` as an image profile:
 * it loads it from the image profile repository, resolves its key through the
 * one key door with the image kind's rule, and sends it through the
 * Concierge's image failover with the image understudy — never a connection
 * profile, whose model is a text model. A connection profile id is refused
 * with a 400 that says so. The pre-flight Concierge reroutes (an Unmoderated
 * chat, a prompt the pre-screen flags) go to the uncensored image desk, as the
 * other image-profile paths do.
 */

import { POST } from '@/server/routes/v1/images/route'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge'
import { FileOpError } from '@/lib/mount-index/file-op-error'
import { resolveProfileApiKey } from '@/lib/profiles/resolve-api-key'
import { imageProfileBase } from '@/lib/profiles/kind-descriptors'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service'
import { classifyContent } from '@/lib/services/dangerous-content/gatekeeper.service'
import { generateImageWithConciergeFailover } from '@/lib/services/dangerous-content/image-failover'
import { getInstanceSettings } from '@/lib/instance-settings'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { readError } from '@/__tests__/helpers/sqlite-fault'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/profiles/resolve-api-key', () => ({
  resolveProfileApiKey: jest.fn(),
}))
jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/provider-routing.service', () => ({
  resolveImageProviderForDangerousContent: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({
  classifyContent: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/image-failover', () => ({
  generateImageWithConciergeFailover: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  MODEL_ROUTE_PREFERENCES: jest.requireActual('@/lib/instance-settings/keys').MODEL_ROUTE_PREFERENCES,
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/llm/cheap-llm', () => ({
  getCheapLLMProvider: jest.fn(() => ({ provider: 'OPENAI', modelName: 'gpt-4o-mini' })),
  DEFAULT_CHEAP_LLM_CONFIG: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: false },
}))
jest.mock('@/lib/atlas/image-reference', () => ({
  loadImageAtlasView: jest.fn(async () => ({ entries: [] })),
  resolveAtlasImageReferences: jest.fn(() => []),
  appendKnownThings: jest.fn((prompt: string) => prompt),
}))

const mockRepos = createMockRepositoryContainer()

const PROFILE_ID = '550e8400-e29b-41d4-a716-446655440000'
const CHAT_ID = '11111111-2222-4333-8444-555555555555'

const imageProfile = {
  id: PROFILE_ID,
  name: 'Brass Easel',
  provider: 'OPENAI',
  modelName: 'gpt-image-1',
  apiKeyId: 'key-1',
  baseUrl: null,
  parameters: {},
  isDefault: true,
  isDangerousCompatible: false,
}

const understudy = {
  id: '66666666-7777-4888-8999-000000000000',
  name: 'Night Shift Painter',
  provider: 'GROK',
  modelName: 'grok-2-image',
  apiKeyId: 'key-2',
  baseUrl: null,
  parameters: {},
  isDefault: false,
  isDangerousCompatible: true,
}

const textConnectionProfile = {
  id: PROFILE_ID,
  name: 'Parlour Chat',
  provider: 'OPENAI',
  modelName: 'gpt-4o',
  apiKeyId: 'key-1',
  baseUrl: null,
  parameters: {},
}

function policy(overrides: Record<string, unknown> = {}) {
  return {
    onDuty: true,
    state: 'moderated',
    failoverAllowed: true,
    routeDirect: false,
    preScreen: { enabled: false, scanImagePrompts: false, scanImageGeneration: false },
    desk: { textProfileId: null, imageProfileId: null },
    source: 'global',
    ...overrides,
  }
}

const ONE_PICTURE = {
  images: [{
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    mimeType: 'image/png',
  }],
  raw: {},
}

function request(body: Record<string, unknown>) {
  const url = new URL('http://localhost:3000/api/v1/images?action=generate')
  return {
    method: 'POST',
    json: jest.fn().mockResolvedValue(body),
    url: url.toString(),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  } as unknown as Request
}

/** What the failover chokepoint was handed, the first time it was called. */
function failoverCall() {
  const call = jest.mocked(generateImageWithConciergeFailover).mock.calls[0]
  return call ? { primary: call[0], options: call[2] as unknown as Record<string, unknown> } : null
}

describe('POST /api/v1/images?action=generate — image profiles (#634)', () => {
  let imageProfilesRepo: { findById: jest.Mock; findAll: jest.Mock }
  let connectionsRepo: { findById: jest.Mock; findAll: jest.Mock; findApiKeyById: jest.Mock }

  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
    jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
    setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, { id: 'user-1', email: 'a@example.com', name: 'Ada' })

    imageProfilesRepo = {
      findById: jest.fn(async (id: string) => (id === imageProfile.id ? imageProfile : id === understudy.id ? understudy : null)),
      findAll: jest.fn(async () => [imageProfile, understudy]),
    }
    connectionsRepo = {
      findById: jest.fn(async () => null),
      findAll: jest.fn(async () => [{ ...textConnectionProfile, id: 'cheap-1', isDefault: true }]),
      findApiKeyById: jest.fn(async () => ({ key_value: 'sk-test' })),
    }
    ;(mockRepos as any).imageProfiles = imageProfilesRepo
    ;(mockRepos as any).connections = connectionsRepo
    ;(mockRepos as any).chats = { findById: jest.fn(async () => ({ id: CHAT_ID, conciergeMode: 'unmoderated', projectId: null })) }
    ;(mockRepos as any).characters = { findAll: jest.fn(async () => []) }

    jest.mocked(getInstanceSettings).mockResolvedValue({} as never)
    jest.mocked(resolveConciergeSettings).mockReturnValue(policy() as never)
    jest.mocked(resolveProfileApiKey).mockResolvedValue({ ok: true, apiKey: 'sk-test' })
    jest.mocked(createImageProvider).mockReturnValue({ generateImage: jest.fn(async () => ONE_PICTURE) } as never)
    jest.mocked(generateImageWithConciergeFailover).mockImplementation(async (primary: any) => ({
      result: ONE_PICTURE,
      profile: primary.profile,
      apiKey: primary.apiKey,
      rerouted: false,
      trail: [],
      moderation: 'moderated',
    }) as never)
  })

  it('refuses a connection profile id with a 400 that says it is not an image profile', async () => {
    imageProfilesRepo.findById.mockResolvedValue(null)
    connectionsRepo.findById.mockResolvedValue(textConnectionProfile)

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/not an image profile/i)
    expect(generateImageWithConciergeFailover).not.toHaveBeenCalled()
  })

  it('refuses an id that names no profile at all with a 400', async () => {
    imageProfilesRepo.findById.mockResolvedValue(null)

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/image profile/i)
    expect(generateImageWithConciergeFailover).not.toHaveBeenCalled()
  })

  it('draws with the image profile, its key from the key door under the image rule, through the image failover', async () => {
    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(201)
    expect(resolveProfileApiKey).toHaveBeenCalledWith(mockRepos, imageProfile, imageProfileBase)
    const call = failoverCall()
    expect(call?.primary).toEqual({ profile: imageProfile, apiKey: 'sk-test' })
    // The image understudy is the chokepoint's default: no connection-profile resolver, no connection labels.
    expect(call?.options.resolveUnderstudy).toBeUndefined()
    expect(call?.options.profileKind).toBeUndefined()
    expect(call?.options.purpose).toBe('dialog')
    expect(call?.options.primaryVia).toBe('primary')
    const body = await response.json()
    expect(body.metadata).toEqual(expect.objectContaining({ provider: 'OPENAI', model: 'gpt-image-1' }))
  })

  // A Locked chat's pictures are not handed to another desk, and the defaults do not know that it is Locked.
  it('draws nothing when the chat it is for cannot be read', async () => {
    const repos = fakeRepositories()
    repos.failReads('chats', 'findById')
    ;(mockRepos as any).chats = repos.container.chats

    // The strict scope: a repository whose reads throw, as they all will.
    const response = await withStrictRepositoryFailures(() =>
      POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID, chatId: CHAT_ID })))

    expect(response.status).toBe(503)
    expect(generateImageWithConciergeFailover).not.toHaveBeenCalled()
  })

  // The defaults say that the Concierge is on duty, whatever the operator chose (S1.P15).
  it.each([
    ['cannot be read', readError('instance_settings'), 503, 'READ_FAILED'],
    ['hold a damaged Concierge', new InvalidSettingError('conciergeSettings', 40, ['enabled']), 500, 'INVALID_ROW'],
    ['hold a damaged background model, which reads the prompt first', new InvalidSettingError('cheapLLMSettings', 40, ['strategy']), 500, 'INVALID_ROW'],
  ])('draws nothing when the settings %s', async (_what, error, status, code) => {
    jest.mocked(getInstanceSettings).mockImplementation((async (options?: { require?: string[] }) => {
      if (error instanceof InvalidSettingError && !options?.require?.includes(error.key)) return {}
      throw error
    }) as never)

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ code })
    expect(generateImageWithConciergeFailover).not.toHaveBeenCalled()
  })

  it('sends a keyless image provider through with an empty key', async () => {
    jest.mocked(resolveProfileApiKey).mockResolvedValue({ ok: true, apiKey: '' })

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(201)
    expect(failoverCall()?.primary).toEqual({ profile: imageProfile, apiKey: '' })
  })

  it('refuses an image profile that needs a key and has none, before any provider call', async () => {
    jest.mocked(resolveProfileApiKey).mockResolvedValue({ ok: false, reason: 'no-key' })

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/API key/)
    expect(generateImageWithConciergeFailover).not.toHaveBeenCalled()
  })

  it('routes an Unmoderated chat direct to the uncensored image desk', async () => {
    jest.mocked(resolveConciergeSettings).mockReturnValue(policy({ state: 'unmoderated', routeDirect: true }) as never)
    jest.mocked(resolveImageProviderForDangerousContent).mockResolvedValue({
      rerouted: true,
      imageProfile: understudy as never,
      apiKey: 'sk-night',
      reason: 'Rerouted',
    })

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID, chatId: CHAT_ID }))

    expect(response.status).toBe(201)
    expect(resolveImageProviderForDangerousContent).toHaveBeenCalledWith(
      imageProfile, 'sk-test', expect.objectContaining({ routeDirect: true }), 'user-1',
    )
    const call = failoverCall()
    expect(call?.primary).toEqual({ profile: understudy, apiKey: 'sk-night' })
    expect(call?.options.primaryVia).toBe('concierge')
    expect(call?.options.chatId).toBe(CHAT_ID)
    expect((await response.json()).metadata.model).toBe('grok-2-image')
  })

  it('reroutes a prompt the pre-screen flags to the uncensored image desk', async () => {
    jest.mocked(resolveConciergeSettings).mockReturnValue(policy({
      preScreen: { enabled: true, scanImagePrompts: true, scanImageGeneration: false },
    }) as never)
    jest.mocked(classifyContent).mockResolvedValue({ verdict: 'flagged', score: 0.9, categories: [], source: 'llm' } as never)
    jest.mocked(resolveImageProviderForDangerousContent).mockResolvedValue({
      rerouted: true,
      imageProfile: understudy as never,
      apiKey: 'sk-night',
      reason: 'Rerouted',
    })

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(201)
    expect(resolveImageProviderForDangerousContent).toHaveBeenCalledWith(imageProfile, 'sk-test', expect.anything(), 'user-1')
    expect(failoverCall()?.primary).toEqual({ profile: understudy, apiKey: 'sk-night' })
    expect(failoverCall()?.options.primaryVia).toBe('concierge')
  })

  it('draws a prompt the pre-screen could not judge on its own profile', async () => {
    jest.mocked(resolveConciergeSettings).mockReturnValue(policy({
      preScreen: { enabled: true, scanImagePrompts: true, scanImageGeneration: false },
    }) as never)
    jest.mocked(classifyContent).mockResolvedValue({ verdict: 'unknown', why: 'failed' })

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(201)
    expect(classifyContent).toHaveBeenCalledTimes(1)
    expect(resolveImageProviderForDangerousContent).not.toHaveBeenCalled()
    expect(failoverCall()?.primary).toEqual({ profile: imageProfile, apiKey: 'sk-test' })
  })

  it('leaves a flagged prompt on its own profile when failover is not allowed', async () => {
    jest.mocked(resolveConciergeSettings).mockReturnValue(policy({
      failoverAllowed: false,
      preScreen: { enabled: true, scanImagePrompts: true, scanImageGeneration: false },
    }) as never)
    jest.mocked(classifyContent).mockResolvedValue({ verdict: 'flagged', score: 0.9, categories: [], source: 'llm' } as never)

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(201)
    expect(resolveImageProviderForDangerousContent).not.toHaveBeenCalled()
    expect(failoverCall()?.primary).toEqual({ profile: imageProfile, apiKey: 'sk-test' })
    expect(failoverCall()?.options.primaryVia).toBe('primary')
  })

  it.each([
    ['a 409 and the reason when the store refuses the picture (L342)', new FileOpError('The document store "Lantern Backgrounds" is in a folder.', 'CONFLICT'), 409, /is in a folder/],
    ['a 502 that says the picture was not saved when the store fails', new Error('disk I/O error'), 502, /^The picture was made, but it could not be saved\.$/],
  ])('answers %s', async (_what, thrown, status, error) => {
    jest.mocked(writeLanternBackgroundToMountStore).mockRejectedValueOnce(thrown)

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect({ status: response.status, error: (await response.json()).error })
      .toEqual({ status, error: expect.stringMatching(error) })
  })

  it('records the picture under the profile that answered after a post-hoc reroute', async () => {
    jest.mocked(generateImageWithConciergeFailover).mockResolvedValue({
      result: ONE_PICTURE,
      profile: understudy,
      apiKey: 'sk-night',
      rerouted: true,
      trail: [],
      moderation: 'uncensored-failover',
    } as never)

    const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))

    expect(response.status).toBe(201)
    // The record is the picture's link meta.
    expect(writeLanternBackgroundToMountStore).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ generationModel: 'grok-2-image', generationModeration: 'uncensored-failover' }),
    }))
    expect((await response.json()).metadata).toEqual(expect.objectContaining({ provider: 'GROK', model: 'grok-2-image' }))
  })

  describe('a batch that comes back or saves only in part (L094)', () => {
    const picture = ONE_PICTURE.images[0]
    const answers = (images: unknown[]) =>
      jest.mocked(generateImageWithConciergeFailover).mockImplementation(async (primary: any) => ({
        result: { images, raw: {} },
        profile: primary.profile,
        apiKey: primary.apiKey,
        rerouted: false,
        trail: [],
        moderation: 'moderated',
      }) as never)
    const stored = (linkId: string) => ({ linkId, sha256: linkId, storedMimeType: 'image/webp', sizeBytes: 4 }) as never
    const ask = () => POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID, options: { n: 3 } }))
    const store = jest.mocked(writeLanternBackgroundToMountStore)

    it('stores and answers the two good pictures of three, and counts the empty one', async () => {
      answers([picture, { data: '', mimeType: 'image/png' }, picture])
      store.mockResolvedValueOnce(stored('link-1')).mockResolvedValueOnce(stored('link-3'))

      const response = await ask()
      const body = await response.json()

      expect(response.status).toBe(201)
      expect(body.data.map((image: { id: string }) => image.id).sort()).toEqual(['link-1', 'link-3'])
      expect(body.failed).toBe(1)
      expect(body.metadata.count).toBe(2)
    })

    it('answers the pictures that were stored when the store fails for another', async () => {
      answers([picture, picture])
      store.mockRejectedValueOnce(new Error('disk I/O error')).mockResolvedValueOnce(stored('link-2'))

      const response = await ask()
      const body = await response.json()

      expect({ status: response.status, ids: body.data?.map((image: { id: string }) => image.id), failed: body.failed })
        .toEqual({ status: 201, ids: ['link-2'], failed: 1 })
    })

    it.each([
      ['every picture is empty', [{ data: '' }, { data: '' }]],
      ['there are no pictures', []],
    ])('is a 502 that says so when %s', async (_what, images) => {
      answers(images)

      const response = await ask()

      expect({ status: response.status, error: (await response.json()).error })
        .toEqual({ status: 502, error: 'Image generation failed: The provider answered with no pictures.' })
    })

    it('counts no failure when every picture is stored', async () => {
      const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))
      expect((await response.json()).failed).toBe(0)
    })

    it('calls initializePlugins once before createImageProvider when the plugin loader is not initialized (#1464)', async () => {
      const order: string[] = []
      jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
      jest.mocked(initializePlugins).mockImplementationOnce(async () => {
        order.push('initializePlugins')
        jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
        return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
      })
      jest.mocked(createImageProvider).mockImplementationOnce((() => {
        order.push('createImageProvider')
        return {}
      }) as never)

      try {
        const response = await POST(request({ prompt: 'a lighthouse at dusk', profileId: PROFILE_ID }))
        expect(response.status).toBe(201)
        expect(initializePlugins).toHaveBeenCalledTimes(1)
        expect(order).toEqual(['initializePlugins', 'createImageProvider'])
      } finally {
        jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
      }
    })
  })
})
