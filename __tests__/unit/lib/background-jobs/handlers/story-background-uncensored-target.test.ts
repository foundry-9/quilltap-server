/**
 * The story-background handler decides whether the crafted prompt is bound for
 * a moderated image provider or a Concierge uncensored one, and passes that as
 * `uncensoredImageTarget`. Appearance sanitization already steps aside for a
 * dangerous chat with an uncensored image profile configured; before this the
 * prompt crafter did not, so an uncensored provider still received a scene with
 * a sheet draped over it.
 *
 * Also locks the moderation-reroute path. Since the Concierge overhaul (phase
 * 1) a refused background is retried once on an uncensored understudy while
 * the Concierge is on duty, in any chat state but Locked — the old bug-133
 * gate that barred a Moderated chat is gone. A concealed prompt is re-crafted
 * candidly for the understudy, from the appearances as written; an already
 * candid prompt (an Unmoderated chat) is resent as-is; a re-craft that fails
 * falls back to the concealed prompt. With the Concierge off duty nothing
 * reroutes, and the Lantern says the painter refused.
 *
 * The scene is cleaned only for a Moderated chat bound for a moderated
 * painter. A chat whose own image profile is uncensored is crafted candidly
 * and left unsanitized in any state; an Unmoderated chat is crafted candidly
 * whatever painter it has.
 *
 * Scaffolding mirrors story-background-sha256.test.ts: subject import first,
 * bare jest.mock() factories, behaviour wired in beforeEach.
 */

import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { handleStoryBackgroundGeneration } from '@/lib/background-jobs/handlers/story-background'
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { convertToWebP } from '@/lib/files/webp-conversion'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override'
import { getCheapLLMProvider, resolveUncensoredCheapLLMSelection } from '@/lib/llm/cheap-llm'
import {
  craftStoryBackgroundPrompt,
  deriveSceneContext,
  extractRoomConversation,
} from '@/lib/memory/cheap-llm-tasks'
import {
  resolveUncensoredImageUnderstudy,
  resolveUncensoredTextUnderstudy,
} from '@/lib/services/dangerous-content/understudy'
import { postConciergeRefusalAnnouncement } from '@/lib/services/concierge-notifications/writer'
import {
  postLanternImageNotification,
  postLanternRefusalNotification,
  readLanternImageAlert,
} from '@/lib/services/lantern-notifications/writer'
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge'
import {
  resolveCharacterAppearances,
  sanitizeAppearancesIfNeeded,
} from '@/lib/image-gen/appearance-resolution'
import { loadImageAtlasView } from '@/lib/atlas/image-reference'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, jest.Mock> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/concierge/resolver', () => ({
  ...jest.requireActual('@/lib/concierge/resolver'),
  resolveConciergeSettings: jest.fn(),
}))
jest.mock('@/lib/concierge/chat-override', () => ({
  // The real derivation and failover gates (anything but Locked may fail
  // over), read by the resolver and the image failover chokepoint the handler
  // calls through; only the route question is steered per test.
  ...jest.requireActual('@/lib/concierge/chat-override'),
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
  selectionFromProfile: jest.fn((p: { id: string; provider: string; modelName: string }) => ({
    provider: p.provider, modelName: p.modelName, connectionProfileId: p.id, isLocal: false,
  })),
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
  sceneDescriptionParts: jest.requireActual('@/lib/image-gen/appearance-resolution').sceneDescriptionParts,
}))
jest.mock('@/lib/wardrobe/resolve-equipped', () => ({
  resolveEquippedOutfitForCharacter: jest.fn(),
}))
jest.mock('@/lib/atlas/image-reference', () => ({
  ...jest.requireActual('@/lib/atlas/image-reference'),
  loadImageAtlasView: jest.fn(async () => ({ entries: [], shadowedCount: 0 })),
}))
jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  readLanternImageAlert: jest.fn().mockResolvedValue(true),
  postLanternImageNotification: jest.fn().mockResolvedValue(undefined),
  postLanternRefusalNotification: jest.fn().mockResolvedValue(null),
}))

const CHAT_ID = 'chat-1'
const WEBP_BYTES = Buffer.from('converted webp bytes')

const CONCEALED_PROMPT = 'a shuttered bedroom, a sheet draped across her hips'
const CANDID_PROMPT = 'a shuttered bedroom, a woman lying nude in tousled sheets'

const mockGetRepositories = jest.mocked(getRepositories)
const mockCreateImageProvider = jest.mocked(createImageProvider)
const mockConvertToWebP = jest.mocked(convertToWebP)
const mockResolveDanger = jest.mocked(resolveConciergeSettings)

const actualResolver = jest.requireActual(
  '@/lib/concierge/resolver',
) as typeof import('@/lib/concierge/resolver')

/** A real policy, from the real resolver, for the given global settings and chat state. */
function policyFor(
  conciergeMode: 'moderated' | 'unmoderated' | 'locked',
  settings: Record<string, unknown> = {},
) {
  return actualResolver.resolveConciergeSettings(
    { conciergeSettings: { ...actualResolver.DEFAULT_CONCIERGE_SETTINGS, ...settings } } as never,
    { conciergeMode },
  )
}
const mockShouldUseUncensoredRoute = jest.mocked(shouldUseUncensoredRoute)
const mockGetCheapLLM = jest.mocked(getCheapLLMProvider)
const mockResolveUncensoredCheap = jest.mocked(resolveUncensoredCheapLLMSelection)
const mockCraftPrompt = jest.mocked(craftStoryBackgroundPrompt)
const mockExtractConversation = jest.mocked(extractRoomConversation)
const mockDeriveScene = jest.mocked(deriveSceneContext)
const mockResolveReroute = jest.mocked(resolveUncensoredImageUnderstudy)
const mockResolveTextUnderstudy = jest.mocked(resolveUncensoredTextUnderstudy)
const mockAnnounceRefusal = jest.mocked(postConciergeRefusalAnnouncement)
const mockPostLantern = jest.mocked(postLanternImageNotification)
const mockPostLanternRefusal = jest.mocked(postLanternRefusalNotification)
const mockWriteLantern = jest.mocked(writeLanternBackgroundToMountStore)
const mockResolveAppearances = jest.mocked(resolveCharacterAppearances)
const mockSanitizeAppearances = jest.mocked(sanitizeAppearancesIfNeeded)

const SELECTION = {
  provider: 'openai', modelName: 'm', connectionProfileId: 'p1', isLocal: false,
} as never

function makeJob(characterIds: string[] = [], extra: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    payload: {
      chatId: CHAT_ID,
      characterIds,
      imageProfileId: 'profile-1',
      sceneContext: 'the morning after',
      projectId: null,
      ...extra,
    },
  } as never
}

const CHARACTER = {
  id: 'char-1',
  name: 'Amy',
  physicalDescription: 'a young woman',
  pronouns: { subject: 'she', object: 'her', possessive: 'her' },
}

const APPEARANCE = {
  characterId: 'char-1',
  characterName: 'Amy',
  physicalDescription: 'a young woman',
 
  clothingDescription: 'naked, barefoot, wearing pearls',
  clothingSource: 'narrative',
  wasSanitized: false,
}

/** The `imageTargetUncensored` argument of the sanitization call. */
function sanitizeRoutesFlag(): boolean {
  return mockSanitizeAppearances.mock.calls[0][2] as boolean
}

/** Make the chat's own image profile uncensored-compatible. */
function ownProfileUncensored() {
  const repos = mockGetRepositories() as never as { imageProfiles: { findById: jest.Mock } }
  repos.imageProfiles.findById.mockResolvedValue({
    id: 'profile-1', apiKeyId: 'key-1', modelName: 'image-model',
    provider: 'openai', name: 'Default Image Profile', parameters: {},
    isDangerousCompatible: true,
  })
}

/** The `uncensoredImageTarget` flag on the nth craft call. */
function craftTargetFlag(call = 0): boolean | undefined {
  const ctx = mockCraftPrompt.mock.calls[call][0] as { uncensoredImageTarget?: boolean }
  return ctx.uncensoredImageTarget
}

/** Wire the Concierge to a dangerous chat, with or without an uncensored image profile. */
function markDangerous(withUncensoredImageProfile: boolean) {
  mockShouldUseUncensoredRoute.mockReturnValue(true)
  mockResolveDanger.mockReturnValue(policyFor('unmoderated', {
    uncensoredImageProfileId: withUncensoredImageProfile ? 'uncensored-image-profile' : null,
  }))
  // Dangerous chats swap the cheap LLM for the uncensored text profile.
  mockResolveUncensoredCheap.mockReturnValue(SELECTION)
}

function imageProviderMock() {
  return mockCreateImageProvider.mock.results[
    mockCreateImageProvider.mock.results.length - 1
  ].value as { generateImage: jest.Mock }
}

beforeEach(() => {
  jest.clearAllMocks()

  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  mockGetRepositories.mockReturnValue({
    disguiseTimeline: { findByChatId: async () => [] },
    chats: {
      findById: jest.fn().mockResolvedValue({
        id: CHAT_ID, projectId: null, title: 'The Morning After',
        sceneState: null, messageCount: 0, contextSummary: null,
      }),
      getMessages: jest.fn().mockResolvedValue([]),
      getEquippedOutfitForCharacter: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue(undefined),
    },
    characters: {
      findById: jest.fn().mockResolvedValue(null),
      findAll: jest.fn().mockResolvedValue([]),
    },
    projects: { findByIdRaw: jest.fn().mockResolvedValue(null) },
    projectDocMountLinks: { findByProjectId: jest.fn().mockResolvedValue([]) },
    imageProfiles: {
      findById: jest.fn().mockResolvedValue({
        id: 'profile-1', apiKeyId: 'key-1', modelName: 'image-model',
        provider: 'openai', name: 'Default Image Profile', parameters: {},
      }),
    },
    connections: {
      findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-test' }),
      findAll: jest.fn().mockResolvedValue([
        { id: 'p1', isDefault: true, provider: 'openai', modelName: 'm' },
      ]),
    },
  } as never)

  mockResolveDanger.mockReturnValue(policyFor('moderated', { enabled: false }))
  mockShouldUseUncensoredRoute.mockReturnValue(false)
  mockGetCheapLLM.mockReturnValue(SELECTION)
  mockResolveUncensoredCheap.mockReturnValue(SELECTION)
  mockExtractConversation.mockReturnValue([])
  mockDeriveScene.mockResolvedValue(null as never)
  mockCraftPrompt.mockResolvedValue({ success: true, result: CONCEALED_PROMPT } as never)
  mockResolveReroute.mockResolvedValue(null as never)
  mockResolveTextUnderstudy.mockResolvedValue(null as never)
  mockResolveAppearances.mockResolvedValue({
    appearances: [APPEARANCE], llmResolved: true,
  } as never)
  mockSanitizeAppearances.mockImplementation(async (a) => a)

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
    blobId: 'blob-1', linkId: 'link-1', relativePath: 'generated/story.webp',
    storedMimeType: 'image/webp', sizeBytes: WEBP_BYTES.length, sha256: 'unused',
  } as never)
})

describe('story-background handler — uncensoredImageTarget', () => {
  it('conceals for an ordinary chat', async () => {
    await handleStoryBackgroundGeneration(makeJob())

    expect(mockCraftPrompt).toHaveBeenCalledTimes(1)
    expect(craftTargetFlag()).toBe(false)
  })

  // An Unmoderated chat is not cleaned, whatever painter it has: a refusal is
  // the failover's to answer, not the crafter's to pre-empt.
  it('crafts candidly for a dangerous chat with NO uncensored image profile configured', async () => {
    markDangerous(false)

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(true)
  })

  it('crafts candidly for a Moderated chat whose own image profile is uncensored', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    ownProfileUncensored()

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(true)
    // It paints on its own profile: no understudy is looked up.
    expect(mockResolveReroute).not.toHaveBeenCalled()
    const [, key] = imageProviderMock().generateImage.mock.calls[0] as [unknown, string]
    expect(key).toBe('sk-test')
  })

  it('crafts candidly for a Moderated chat whose own image profile IS the configured desk', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated', { uncensoredImageProfileId: 'profile-1' }))

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(true)
  })

  it('still conceals for a Locked chat on a moderated painter', async () => {
    mockResolveDanger.mockReturnValue(policyFor('locked'))

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(false)
  })

  it('crafts candidly for a dangerous chat with an uncensored image profile configured', async () => {
    markDangerous(true)

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(true)
  })

  it('crafts candidly for an operator-Unmoderated chat with the pre-screen off (real predicate + resolver)', async () => {
    // The regression that motivated the operator's own state control: the operator
    // asserts the chat spicy, the pre-screen is off, and the prompt must still
    // go out candid and bound for the uncensored profile — with every scan
    // disabled (nothing left to classify).
    const actualOverride = jest.requireActual('@/lib/concierge/chat-override')
    mockShouldUseUncensoredRoute.mockImplementation(actualOverride.shouldUseUncensoredRoute)
    mockResolveDanger.mockImplementation(actualResolver.resolveConciergeSettings)

    const repos = mockGetRepositories() as never as {
      chats: { findById: jest.Mock }
    }
    repos.chats.findById.mockResolvedValue({
      id: CHAT_ID, projectId: null, title: 'The Morning After',
      sceneState: null, messageCount: 0, contextSummary: null,
      conciergeMode: 'unmoderated', conciergeModeSetBy: 'operator', isDangerousChat: false,
    })
    jest.mocked(getInstanceSettings).mockResolvedValue({
      conciergeSettings: {
        ...actualResolver.DEFAULT_CONCIERGE_SETTINGS,
        uncensoredImageProfileId: 'uncensored-image-profile',
      },
    } as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(true)
    // The resolver's policy actually reached the handler routing direct,
    // with every scan off.
    const resolved = mockResolveDanger.mock.results[0].value as ReturnType<typeof resolveConciergeSettings>
    expect(resolved.source).toBe('chat-unmoderated')
    expect(resolved.routeDirect).toBe(true)
    expect(resolved.preScreen.scanImagePrompts).toBe(false)
  })

  it('crafts candidly for an Unmoderated chat even while the Concierge is off duty (real predicate + resolver)', async () => {
    const actualOverride = jest.requireActual('@/lib/concierge/chat-override')
    mockShouldUseUncensoredRoute.mockImplementation(actualOverride.shouldUseUncensoredRoute)
    mockResolveDanger.mockImplementation(actualResolver.resolveConciergeSettings)

    const repos = mockGetRepositories() as never as {
      chats: { findById: jest.Mock }
    }
    repos.chats.findById.mockResolvedValue({
      id: CHAT_ID, projectId: null, title: 'The Morning After',
      sceneState: null, messageCount: 0, contextSummary: null,
      conciergeMode: 'unmoderated', conciergeModeSetBy: 'operator', isDangerousChat: false,
    })
    jest.mocked(getInstanceSettings).mockResolvedValue({
      conciergeSettings: {
        ...actualResolver.DEFAULT_CONCIERGE_SETTINGS,
        enabled: false,
        uncensoredImageProfileId: 'uncensored-image-profile',
      },
    } as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag()).toBe(true)
    const resolved = mockResolveDanger.mock.results[0].value as ReturnType<typeof resolveConciergeSettings>
    expect(resolved.source).toBe('off-duty')
    // Off duty: no up-front route to the desk, so the ordinary painter has it.
    expect(mockResolveReroute).not.toHaveBeenCalled()
  })
})

describe('story-background handler — appearance sanitization gate', () => {
  /** Put a character in the job so appearance resolution actually runs. */
  function withCharacter() {
    const repos = mockGetRepositories() as unknown as Record<string, unknown>
    mockGetRepositories.mockReturnValue({
      disguiseTimeline: { findByChatId: async () => [] },
      ...repos,
      characters: {
        findById: jest.fn().mockResolvedValue(CHARACTER),
        findAll: jest.fn().mockResolvedValue([CHARACTER]),
      },
    } as never)
  }

  // Bug 133. The handler used to hand sanitization "an uncensored profile is
  // configured", but story backgrounds never route up front — so a moderated
  // chat's raw "naked, barefoot" appearance text sailed past the sanitizer and
  // into a prompt crafter working for a provider that promptly refused it.
  it('asks the sanitizer about routing, not about mere configuration', async () => {
    markDangerous(true)
    mockShouldUseUncensoredRoute.mockReturnValue(false) // ...but this chat is moderated
    withCharacter()

    await handleStoryBackgroundGeneration(makeJob(['char-1']))

    expect(mockSanitizeAppearances).toHaveBeenCalledTimes(1)
    expect(sanitizeRoutesFlag()).toBe(false)
  })

  it('leaves an Unmoderated chat bound for the uncensored provider accurate', async () => {
    markDangerous(true)
    withCharacter()

    await handleStoryBackgroundGeneration(makeJob(['char-1']))

    expect(sanitizeRoutesFlag()).toBe(true)
  })

  it('tells the sanitizer a Moderated chat on its own uncensored profile is bound uncensored', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    withCharacter()
    ownProfileUncensored()

    await handleStoryBackgroundGeneration(makeJob(['char-1']))

    expect(sanitizeRoutesFlag()).toBe(true)
  })

  // The re-dressing sanitizer ("wearing nothing" → "casual clothes") used to
  // run here, handing the concealment-trained crafter a different scene.
  it('asks the sanitizer to flag undressed characters rather than re-dress them', async () => {
    markDangerous(true)
    mockShouldUseUncensoredRoute.mockReturnValue(false)
    withCharacter()

    await handleStoryBackgroundGeneration(makeJob(['char-1']))

    expect(mockSanitizeAppearances.mock.calls[0][6]).toBe('conceal')
  })

  it('marks a flagged character for concealment in the crafter input', async () => {
    markDangerous(true)
    mockShouldUseUncensoredRoute.mockReturnValue(false)
    withCharacter()
    mockSanitizeAppearances.mockImplementation(async (a) =>
      a.map(x => ({
        ...x,
        physicalDescription: 'a young woman, unclothed, wearing pearls',
        clothingDescription: '',
        wasSanitized: true,
        needsConcealment: true,
      })) as never,
    )

    await handleStoryBackgroundGeneration(makeJob(['char-1']))

    const ctx = mockCraftPrompt.mock.calls[0][0] as { characters: Array<{ description: string }> }
    expect(ctx.characters[0].description).toMatch(/unclothed, wearing pearls\. Undressed in this scene; depict with cinematic concealment\.$/)
    expect(ctx.characters[0].description).not.toMatch(/Wearing:/)
  })
})

describe('story-background handler — moderation reroute', () => {
  const UNCENSORED = {
    id: 'uncensored-image-profile', provider: 'openai', name: 'Kestrel Studio',
    modelName: 'uncensored-model', parameters: {},
  }

  /** First provider instance rejects for moderation; the reroute target accepts. */
  function rejectThenReroute() {
    mockResolveReroute.mockResolvedValue({ profile: UNCENSORED, apiKey: 'sk-uncensored' } as never)

    let call = 0
    mockCreateImageProvider.mockImplementation(() => {
      call += 1
      return (call === 1
        ? { generateImage: jest.fn().mockRejectedValue(new Error('Generated image rejected by content moderation.')) }
        : {
            generateImage: jest.fn().mockResolvedValue({
              images: [{ b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png', revisedPrompt: null }],
            }),
          }) as never
    })
  }

  function firstSentPrompt(): string {
    const first = mockCreateImageProvider.mock.results[0].value as { generateImage: jest.Mock }
    return (first.generateImage.mock.calls[0][0] as { prompt: string }).prompt
  }

  /** Concealed for the first painter, candid when asked for the understudy. */
  function craftByTarget() {
    mockCraftPrompt.mockImplementation(async (ctx) => ({
      success: true,
      result: (ctx as { uncensoredImageTarget?: boolean }).uncensoredImageTarget ? CANDID_PROMPT : CONCEALED_PROMPT,
    }) as never)
  }

  it('reroutes a Moderated chat while the Concierge is on duty, re-crafting the concealed prompt candidly for the understudy', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    rejectThenReroute()
    craftByTarget()

    await handleStoryBackgroundGeneration(makeJob())

    expect(mockResolveReroute).toHaveBeenCalledWith(
      expect.objectContaining({ userId: SINGLE_USER_ID, exclude: ['profile-1'] }),
    )
    // The ordinary painter was offered the concealed prompt...
    expect(craftTargetFlag(0)).toBe(false)
    expect(firstSentPrompt()).toContain(CONCEALED_PROMPT)
    // ...and the understudy a candid one, crafted for its provider.
    expect(mockCraftPrompt).toHaveBeenCalledTimes(2)
    expect(craftTargetFlag(1)).toBe(true)
    expect((mockCraftPrompt.mock.calls[1][0] as { provider: string }).provider).toBe(UNCENSORED.provider)
    const second = imageProviderMock().generateImage.mock.calls[0][0] as { prompt: string }
    expect(second.prompt).toContain(CANDID_PROMPT)
    expect(second.prompt).not.toContain(CONCEALED_PROMPT)

    expect(mockAnnounceRefusal).toHaveBeenCalledWith(expect.objectContaining({
      chatId: CHAT_ID,
      kind: 'refusal-rerouted',
      details: expect.objectContaining({ purpose: 'lantern', answeringProfileName: 'Kestrel Studio' }),
    }))
    // The Lantern's bubble carries the call sheet: refused, then answered —
    // and the prompt that was actually painted.
    const lanternCall = mockPostLantern.mock.calls[0][0] as {
      prompt?: string
      routeTrail?: Array<{ outcome: string; profileKind?: string }>
    }
    expect(lanternCall.prompt).toBe(CANDID_PROMPT)
    expect(lanternCall.routeTrail?.map(a => a.outcome)).toEqual(['refused', 'answered'])
    expect(lanternCall.routeTrail?.every(a => a.profileKind === 'image')).toBe(true)
    // The link's meta records the model that actually drew it, and what it was sent.
    expect((mockWriteLantern.mock.calls[0][0] as { meta: unknown }).meta).toMatchObject({
      generationModel: 'uncensored-model',
      generationPrompt: CANDID_PROMPT,
    })
  })

  it('describes the understudy\'s scene from the appearances as written, not the cleaned ones', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    rejectThenReroute()
    craftByTarget()
    const repos = mockGetRepositories() as unknown as Record<string, unknown>
    mockGetRepositories.mockReturnValue({
      disguiseTimeline: { findByChatId: async () => [] },
      ...repos,
      characters: {
        findById: jest.fn().mockResolvedValue(CHARACTER),
        findAll: jest.fn().mockResolvedValue([CHARACTER]),
      },
    } as never)
    mockSanitizeAppearances.mockImplementation(async (a) =>
      a.map(x => ({
        ...x,
        physicalDescription: 'a young woman, unclothed, wearing pearls',
        clothingDescription: '',
        wasSanitized: true,
        needsConcealment: true,
      })) as never,
    )

    await handleStoryBackgroundGeneration(makeJob(['char-1']))

    const concealed = mockCraftPrompt.mock.calls[0][0] as { characters: Array<{ description: string }> }
    const candid = mockCraftPrompt.mock.calls[1][0] as { characters: Array<{ description: string }> }
    expect(concealed.characters[0].description).toMatch(/cinematic concealment/)
    expect(candid.characters[0].description).toContain('naked, barefoot, wearing pearls')
    expect(candid.characters[0].description).not.toMatch(/cinematic concealment/)
  })

  it('asks the uncensored text understudy when the cheap LLM declines the candid re-craft', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    rejectThenReroute()
    mockResolveTextUnderstudy.mockResolvedValue({
      profile: { id: 'uncensored-text', provider: 'openrouter', modelName: 'frank-model', name: 'Frank' },
      apiKey: 'sk-frank',
    } as never)
    // The cheap LLM conceals happily but returns nothing when asked to be candid.
    mockCraftPrompt.mockImplementation(async (ctx, selection) => {
      const candid = (ctx as { uncensoredImageTarget?: boolean }).uncensoredImageTarget === true
      const uncensoredCrafter = (selection as { connectionProfileId?: string }).connectionProfileId === 'uncensored-text'
      return { success: true, result: !candid ? CONCEALED_PROMPT : uncensoredCrafter ? CANDID_PROMPT : '' } as never
    })

    await handleStoryBackgroundGeneration(makeJob())

    // Concealed, candid on the cheap LLM (empty), candid on the understudy.
    expect(mockCraftPrompt).toHaveBeenCalledTimes(3)
    expect(mockResolveTextUnderstudy).toHaveBeenCalledWith(
      expect.objectContaining({ userId: SINGLE_USER_ID, exclude: ['p1'] }),
    )
    expect(craftTargetFlag(2)).toBe(true)
    const second = imageProviderMock().generateImage.mock.calls[0][0] as { prompt: string }
    expect(second.prompt).toContain(CANDID_PROMPT)
  })

  it('does not look for a text understudy when the first candid re-craft answers', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    rejectThenReroute()
    craftByTarget()

    await handleStoryBackgroundGeneration(makeJob())

    expect(mockResolveTextUnderstudy).not.toHaveBeenCalled()
  })

  it('resends the concealed prompt when the candid re-craft comes back empty and nobody else can write it', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    rejectThenReroute()
    mockCraftPrompt.mockImplementation(async (ctx) => ({
      success: true,
      result: (ctx as { uncensoredImageTarget?: boolean }).uncensoredImageTarget ? '' : CONCEALED_PROMPT,
    }) as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(mockCraftPrompt).toHaveBeenCalledTimes(2)
    const second = imageProviderMock().generateImage.mock.calls[0][0] as { prompt: string }
    expect(second.prompt).toContain(CONCEALED_PROMPT)
    expect((mockPostLantern.mock.calls[0][0] as { prompt?: string }).prompt).toBe(CONCEALED_PROMPT)
  })

  it('does not reroute while the Concierge is off duty, sends an Unmoderated chat\'s prompt candid, and the Lantern says so', async () => {
    mockShouldUseUncensoredRoute.mockReturnValue(true)
    mockResolveDanger.mockReturnValue(policyFor('unmoderated', {
      enabled: false,
      uncensoredImageProfileId: 'uncensored-image-profile',
    }))
    rejectThenReroute()

    // A refusal is an outcome: the job completes and the backdrop stays.
    await handleStoryBackgroundGeneration(makeJob())

    expect(craftTargetFlag(0)).toBe(true)
    expect(mockResolveReroute).not.toHaveBeenCalled()
    expect(mockAnnounceRefusal).not.toHaveBeenCalled()
    expect(mockPostLanternRefusal).toHaveBeenCalledTimes(1)
    expect(mockPostLantern).not.toHaveBeenCalled()
  })

  it('completes the job with one Lantern refusal bubble, and no Concierge bubble, when there is no uncensored understudy', async () => {
    markDangerous(false)
    rejectThenReroute()
    mockResolveReroute.mockResolvedValue(null as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(mockAnnounceRefusal).not.toHaveBeenCalled()
    expect(mockPostLanternRefusal).toHaveBeenCalledTimes(1)
    const bubble = mockPostLanternRefusal.mock.calls[0][0] as {
      chatId: string
      refusal: { kind: string }
      routeTrail?: Array<{ outcome: string }>
    }
    expect(bubble.chatId).toBe(CHAT_ID)
    expect(bubble.refusal.kind).toBe('background-refused')
    expect(bubble.routeTrail?.map(a => a.outcome)).toEqual(['refused'])
    // No new backdrop was set.
    const repos = mockGetRepositories() as never as { chats: { update: jest.Mock } }
    expect(repos.chats.update).not.toHaveBeenCalledWith(CHAT_ID, expect.objectContaining({ storyBackgroundImageId: expect.anything() }))
  })

  it('"Try uncensored" paints on the understudy first, crafts candidly, and marks the trail via the Concierge', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    mockResolveReroute.mockResolvedValue({ profile: UNCENSORED, apiKey: 'sk-uncensored' } as never)

    await handleStoryBackgroundGeneration(makeJob([], { forceUncensored: true }))

    expect(mockResolveReroute).toHaveBeenCalledWith(expect.objectContaining({ exclude: ['profile-1'] }))
    expect(craftTargetFlag(0)).toBe(true)
    expect(mockCreateImageProvider).toHaveBeenCalledTimes(1)
    const [, key] = imageProviderMock().generateImage.mock.calls[0] as [unknown, string]
    expect(key).toBe('sk-uncensored')
    const lanternCall = mockPostLantern.mock.calls[0][0] as { routeTrail?: Array<{ via: string; outcome: string }> }
    expect(lanternCall.routeTrail).toEqual([expect.objectContaining({ via: 'concierge', outcome: 'answered', profileId: UNCENSORED.id })])
  })

  it('"Try uncensored" never hands the backdrop back to a painter the refusal\'s trail names', async () => {
    // An Unmoderated chat sent straight to desk D, which refused: the retry
    // carries D's id and the run-time lookup must exclude it.
    markDangerous(true)
    mockResolveReroute.mockResolvedValue({ profile: UNCENSORED, apiKey: 'sk-uncensored' } as never)

    await handleStoryBackgroundGeneration(makeJob([], { forceUncensored: true, excludeImageProfileIds: ['desk-d'] }))

    expect(mockResolveReroute).toHaveBeenCalledWith(expect.objectContaining({
      exclude: expect.arrayContaining(['profile-1', 'desk-d']),
    }))
  })

  it('"Try uncensored" never fails over to a painter already on the trail when the forced one refuses too (#680)', async () => {
    // Painter P refused, then desk D: the retry forces U, which refuses as
    // well. The failover's understudy lookup must exclude U, the chat's own
    // profile and D, never sending D the scene a second time.
    markDangerous(true)
    mockResolveReroute.mockResolvedValue({ profile: UNCENSORED, apiKey: 'sk-uncensored' } as never)
    mockCreateImageProvider.mockImplementation(() => ({
      generateImage: jest.fn().mockRejectedValue(new Error('Generated image rejected by content moderation.')),
    }) as never)

    await handleStoryBackgroundGeneration(makeJob([], { forceUncensored: true, excludeImageProfileIds: ['painter-p', 'desk-d'] }))

    // First lookup: the forced painter. Second: the failover's understudy.
    expect(mockResolveReroute).toHaveBeenCalledTimes(2)
    const failoverExclude = (mockResolveReroute.mock.calls[1][0] as { exclude: string[] }).exclude
    expect(failoverExclude).toEqual(expect.arrayContaining([UNCENSORED.id, 'profile-1', 'painter-p', 'desk-d']))
  })

  it('an ordinary job excludes only its primary from the failover\'s understudy', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    rejectThenReroute()

    await handleStoryBackgroundGeneration(makeJob())

    const failoverExclude = (mockResolveReroute.mock.calls[0][0] as { exclude: string[] }).exclude
    expect(failoverExclude).toEqual(['profile-1'])
  })

  it('"Try uncensored" abandons quietly when there is no understudy at run time', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    mockResolveReroute.mockResolvedValue(null as never)

    await handleStoryBackgroundGeneration(makeJob([], { forceUncensored: true }))

    expect(mockCreateImageProvider).not.toHaveBeenCalled()
    expect(mockCraftPrompt).not.toHaveBeenCalled()
  })

  it('resends the already-candid prompt for an Unmoderated chat, without re-crafting', async () => {
    markDangerous(true)
    rejectThenReroute()
    mockCraftPrompt.mockResolvedValue({ success: true, result: CANDID_PROMPT } as never)

    await handleStoryBackgroundGeneration(makeJob())

    // One craft, made candidly up front — the reroute has nothing to un-drape.
    expect(mockCraftPrompt).toHaveBeenCalledTimes(1)
    expect(craftTargetFlag(0)).toBe(true)
    expect(firstSentPrompt()).toContain(CANDID_PROMPT)

    const sent = imageProviderMock().generateImage.mock.calls[0][0] as { prompt: string }
    expect(sent.prompt).toContain(CANDID_PROMPT)
  })

  it('sends an Unmoderated chat straight to the uncensored desk: the ordinary painter never sees the candid prompt', async () => {
    markDangerous(true)
    mockResolveReroute.mockResolvedValue({ profile: UNCENSORED, apiKey: 'sk-uncensored' } as never)
    mockCraftPrompt.mockResolvedValue({ success: true, result: CANDID_PROMPT } as never)

    await handleStoryBackgroundGeneration(makeJob())

    // One provider built, and it is the desk's — no refusal needed to get there.
    expect(mockCreateImageProvider).toHaveBeenCalledTimes(1)
    const first = mockCreateImageProvider.mock.results[0].value as { generateImage: jest.Mock }
    const [params, key] = first.generateImage.mock.calls[0] as [{ prompt: string; model?: string }, string]
    expect(key).toBe('sk-uncensored')
    expect(params.prompt).toContain(CANDID_PROMPT)
    expect(mockAnnounceRefusal).not.toHaveBeenCalled()
  })

  it('leaves a non-moderation failure alone: no reroute, no announcement', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated'))
    mockCreateImageProvider.mockImplementation(() => ({
      generateImage: jest.fn().mockRejectedValue(new Error('429 Too Many Requests')),
    }) as never)

    await expect(handleStoryBackgroundGeneration(makeJob())).rejects.toThrow(/429/)
    expect(mockResolveReroute).not.toHaveBeenCalled()
    expect(mockAnnounceRefusal).not.toHaveBeenCalled()
  })
})

describe('story-background handler — Atlas things (atlas spec §5.8)', () => {
  const origin = { scope: 'project' as const, id: 'project-1', name: 'The Quest' }
  const convertible = {
    id: 'conv', name: 'Convertible', aliases: ['car'], graphicPrompt: "A 1930's roadster, silver.", knowledge: null,
    imageFileId: null, metadata: {}, folder: '', archivedAt: null, createdAt: 'x', updatedAt: 'x', origin, mountPointId: 'mp',
  }

  it('crafts exactly as before when nothing is named (no knownThings key)', async () => {
    await handleStoryBackgroundGeneration(makeJob())
    expect(mockCraftPrompt.mock.calls[0][0]).not.toHaveProperty('knownThings')
  })

  it('offers a thing the scenario names to the crafter, without appending it', async () => {
    jest.mocked(loadImageAtlasView).mockResolvedValueOnce({ entries: [convertible], shadowedCount: 0 } as never)
    const repos = mockGetRepositories() as never as { chats: { findById: jest.Mock } }
    repos.chats.findById.mockResolvedValue({
      id: CHAT_ID, projectId: 'project-1', title: 'Indoors', sceneState: null, messageCount: 0, contextSummary: null,
      scenarioText: 'They arrive in the convertible.',
    })
    await handleStoryBackgroundGeneration(makeJob([], { sceneContext: 'the drawing room by the fire' }))
    expect(mockCraftPrompt.mock.calls[0][0]).toMatchObject({
      knownThings: [{ name: 'Convertible', aliases: ['car'], look: "A 1930's roadster, silver." }],
    })
    const generated = imageProviderMock().generateImage.mock.calls[0][0] as { prompt: string }
    expect(generated.prompt).not.toContain('roadster')
  })

  it('never offers a thing whose term a seat\'s disguise answers to, even for a seat not in the picture', async () => {
    // Olga sits in the room (not depicted) wearing a disguise called
    // "Convertible": the scenario's "convertible" is her, not the roadster.
    jest.mocked(loadImageAtlasView).mockResolvedValueOnce({ entries: [convertible], shadowedCount: 0 } as never)
    const repos = mockGetRepositories() as never as {
      chats: { findById: jest.Mock }
      characters: { findAll: jest.Mock }
      disguiseTimeline?: { findByChatId: jest.Mock }
    }
    repos.chats.findById.mockResolvedValue({
      id: CHAT_ID, projectId: 'project-1', title: 'Indoors', sceneState: null, messageCount: 0, contextSummary: null,
      scenarioText: 'They arrive in the convertible.',
      participants: [{ id: 'seat-o', type: 'CHARACTER', characterId: 'char-o', status: 'active', displayOrder: 0 }],
    })
    repos.characters.findAll.mockResolvedValue([{ id: 'char-o', name: 'Olga', aliases: [] }])
    repos.disguiseTimeline = {
      findByChatId: jest.fn().mockResolvedValue([{
        id: '33333333-3333-4333-8333-333333333333', chatId: CHAT_ID, participantId: 'seat-o', characterId: 'char-o',
        entryIndex: 0, effectiveAt: '1970-01-01T00:00:00.000Z', kind: 'on',
        disguiseId: '22222222-2222-4222-8222-222222222222', disguiseName: 'Convertible',
        snapshot: {
          disguiseId: '22222222-2222-4222-8222-222222222222', name: 'Convertible', aliases: [],
          pronouns: { subject: 'she', object: 'her', possessive: 'her' }, age: null, identity: null, description: null,
          physicalDescription: 'A woman in a driving coat.', physicalPrompts: {}, humanoid: true, wearerNotes: null,
          outfit: [], portraitImageId: null, source: null, takenAt: '2026-12-02T10:00:00.000Z',
        },
        announcement: 'arrival', knownTo: [], outfitEntryBefore: null, sourceMountPointId: null, sourcePath: null,
        hostMessageId: null, source: 'chat-start', createdAt: '2026-12-02T10:00:00.000Z',
      }]),
    }

    await handleStoryBackgroundGeneration(makeJob([], { sceneContext: 'the drawing room by the fire' }))

    expect(mockCraftPrompt.mock.calls[0][0]).not.toHaveProperty('knownThings')
  })
})

describe('story-background handler — the Lantern\'s notices read nothing after the job writes the chat (#693)', () => {
  it('reads the image alert before the first chat write and hands it to the announcement', async () => {
    jest.mocked(readLanternImageAlert).mockResolvedValue(false)

    await handleStoryBackgroundGeneration(makeJob())

    const repos = mockGetRepositories() as never as { chats: { update: jest.Mock } }
    expect(repos.chats.update).toHaveBeenCalled()
    expect(jest.mocked(readLanternImageAlert).mock.invocationCallOrder[0])
      .toBeLessThan(repos.chats.update.mock.invocationCallOrder[0])
    expect(mockPostLantern).toHaveBeenCalledWith(expect.objectContaining({ alertEnabled: false }))
  })

  it('tells the refusal writer the chat is already loaded', async () => {
    mockResolveDanger.mockReturnValue(policyFor('moderated', { enabled: false }))
    mockCreateImageProvider.mockImplementation(() => ({
      generateImage: jest.fn().mockRejectedValue(new Error('Generated image rejected by content moderation.')),
    }) as never)

    await handleStoryBackgroundGeneration(makeJob())

    expect(mockPostLanternRefusal).toHaveBeenCalledWith(expect.objectContaining({ chatLoaded: true }))
  })
})
