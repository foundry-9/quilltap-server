/**
 * Regression: the bikini case (Concierge overhaul, phase 1).
 *
 * A Moderated chat with the Concierge on duty; the classifier does not flag the prompt;
 * the ordinary image provider refuses it (a Gemini IMAGE_SAFETY rejection);
 * one image profile is merely ticked "Uncensored-compatible" with no explicit
 * Concierge pick. Before the overhaul the post-hoc reroute required the
 * explicit pick, the tool returned an error, and nothing in the Salon said the
 * Concierge had looked. Now the understudy draws it, the tool result names the
 * model that actually answered, the result carries a two-entry trail for the
 * TOOL message, and the Concierge posts one `refusal-rerouted` bubble.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/plugins/provider-registry', () => ({ getImageProviderConstraints: jest.fn(() => null) }))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))
jest.mock('@/lib/llm/cheap-llm-user-selection', () => ({
  resolveCheapLLMSelectionForUser: jest.fn(async () => ({
    selection: { provider: 'OPENAI', modelName: 'cheap', connectionProfileId: 'cheap-1', isLocal: false },
  })),
  selectCheapLLMFromProfiles: jest.fn(() => null),
}))
jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({
  classifyContent: jest.fn(async () => ({ verdict: 'clear', score: 0.1, categories: [], source: 'llm' })),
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
import { getRepositories } from '@/lib/repositories/factory'
import { getInstanceSettings } from '@/lib/instance-settings'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { postConciergeRefusalAnnouncement } from '@/lib/services/concierge-notifications/writer'
import { postLanternImageNotification } from '@/lib/services/lantern-notifications/writer'
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge'
import { FileOpError } from '@/lib/mount-index/file-op-error'

const USER = 'user-1'
const CHAT = 'chat-1'
const HOUSE = {
  id: '11111111-1111-4111-8111-111111111111', userId: USER, name: 'House Painter',
  provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image', apiKeyId: 'key-house',
  isDangerousCompatible: false, parameters: {},
}
const KESTREL = {
  id: '22222222-2222-4222-8222-222222222222', userId: USER, name: 'Kestrel Studio',
  provider: 'GROK', modelName: 'grok-2-image', apiKeyId: 'key-kestrel',
  isDangerousCompatible: true, parameters: {},
}

function wire(
  duty: 'on-duty' | 'off-duty' = 'on-duty',
  conciergeMode: 'moderated' | 'unmoderated' | null = null,
) {
  jest.mocked(getInstanceSettings).mockResolvedValue({
    conciergeSettings: {
      enabled: duty === 'on-duty',
      uncensoredImageProfileId: null, // "Auto-detect": no explicit pick
      autoSwitchAfterRefusals: 2,
      newChatsStartAs: 'moderated',
      display: { mode: 'SHOW', showWarningBadges: true },
      preScreen: {
        enabled: true, threshold: 0.7, scanTextChat: true, scanImagePrompts: true,
        scanImageGeneration: false, summaryClassification: false,
      },
    },
  } as never)
  ;(getRepositories as jest.Mock).mockReturnValue({
    imageProfiles: {
      findById: jest.fn(async (id: string) => [HOUSE, KESTREL].find(p => p.id === id) ?? null),
      findAll: jest.fn(async () => [HOUSE, KESTREL]),
    },
    connections: {
      findApiKeyById: jest.fn(async (id: string) => ({ id, key_value: `sk-${id}` })),
      findAll: jest.fn(async () => []),
    },
    chats: {
      // Moderated unless told otherwise, not flagged.
      findById: jest.fn(async () => ({ id: CHAT, participants: [], conciergeMode, isDangerousChat: false })),
      getMessages: jest.fn(async () => []),
    },
    characters: { findById: jest.fn(async () => null) },
  })

  const house = {
    generateImage: jest.fn(async () => {
      throw Object.assign(new Error('Gemini declined the image: finishReason IMAGE_SAFETY'), {
        code: 'MODERATION_REJECTED',
        providerReason: 'IMAGE_SAFETY',
      })
    }),
  }
  const kestrel = {
    generateImage: jest.fn(async () => ({
      images: [{ b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png' }],
    })),
  }
  ;(createImageProvider as jest.Mock).mockImplementation((provider: string) =>
    provider === 'GROK' ? kestrel : house)
  return { house, kestrel }
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('generate_image — the bikini case', () => {
  it('reroutes a refused portrait to a merely-compatible profile and says so', async () => {
    const { house, kestrel } = wire()

    const result = await executeImageGenerationTool(
      { prompt: 'head-and-shoulders portrait of a woman in a bikini' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT },
    )

    expect(result.success).toBe(true)
    expect(house.generateImage).toHaveBeenCalledTimes(1)
    expect(kestrel.generateImage).toHaveBeenCalledTimes(1)

    // The tool result names the model that actually answered.
    expect(result.provider).toBe('GROK')
    expect(result.model).toBe('grok-2-image')
    expect(result.message).toContain('grok-2-image')
    expect((jest.mocked(writeLanternBackgroundToMountStore).mock.calls[0][0] as { meta: { generationModel: string } }).meta.generationModel).toBe('grok-2-image')

    // A two-entry trail for the TOOL message.
    expect(result.routeTrail?.map(a => [a.profileName, a.via, a.outcome, a.evidence, a.profileKind])).toEqual([
      ['House Painter', 'primary', 'refused', 'typed-error', 'image'],
      ['Kestrel Studio', 'concierge', 'answered', undefined, 'image'],
    ])

    // Exactly one Concierge bubble, and it is the reroute.
    expect(postConciergeRefusalAnnouncement).toHaveBeenCalledTimes(1)
    expect(postConciergeRefusalAnnouncement).toHaveBeenCalledWith(expect.objectContaining({
      chatId: CHAT,
      kind: 'refusal-rerouted',
      details: expect.objectContaining({ answeringProfileName: 'Kestrel Studio', purpose: 'tool' }),
    }))
    // The Lantern's bubble for the picture carries the call sheet as well.
    expect((postLanternImageNotification as jest.Mock).mock.calls[0][0].routeTrail).toHaveLength(2)

    // The result, its URLs and the notice name the picture by the link the
    // Lantern write created (refactor 4.17, Phase 3).
    expect(result.images?.[0]).toMatchObject({
      id: 'link-b1',
      url: '/api/v1/images/link-b1',
      filepath: '/api/v1/files/link-b1',
    })
    expect((postLanternImageNotification as jest.Mock).mock.calls[0][0].linkId).toBe('link-b1')
  })

  it('never hands a refused picture to an understudy the caller names as already refused (#680)', async () => {
    const { house, kestrel } = wire()

    const result = await executeImageGenerationTool(
      { prompt: 'head-and-shoulders portrait of a woman in a bikini' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT, excludeImageProfileIds: [KESTREL.id] },
    )

    expect(result.success).toBe(false)
    expect(house.generateImage).toHaveBeenCalledTimes(1)
    expect(kestrel.generateImage).not.toHaveBeenCalled()
  })

  it('with the Concierge off duty, fails with the trail and announces nothing', async () => {
    const { kestrel } = wire('off-duty')

    const result = await executeImageGenerationTool(
      { prompt: 'head-and-shoulders portrait of a woman in a bikini' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT },
    )

    expect(result.success).toBe(false)
    expect(kestrel.generateImage).not.toHaveBeenCalled()
    expect(result.routeTrail).toEqual([
      expect.objectContaining({ profileName: 'House Painter', outcome: 'refused' }),
    ])
    expect(postConciergeRefusalAnnouncement).not.toHaveBeenCalled()
  })

  it('routes an Unmoderated chat straight to the uncensored desk, with no refusal to announce', async () => {
    const { house, kestrel } = wire('on-duty', 'unmoderated')

    const result = await executeImageGenerationTool(
      { prompt: 'head-and-shoulders portrait of a woman in a bikini' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT },
    )

    expect(result.success).toBe(true)
    expect(house.generateImage).not.toHaveBeenCalled()
    expect(kestrel.generateImage).toHaveBeenCalledTimes(1)
    expect(result.model).toBe('grok-2-image')
    expect(postConciergeRefusalAnnouncement).not.toHaveBeenCalled()
  })

  it('writes the picture\'s meta, moderation record included, and the chat as its subject beside the link (refactor 4.17 Phase 7)', async () => {
    wire()

    const result = await executeImageGenerationTool(
      { prompt: 'head-and-shoulders portrait of a woman in a bikini' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT },
    )

    expect(result.success).toBe(true)
    expect(writeLanternBackgroundToMountStore).toHaveBeenCalledTimes(1)
    const arg = jest.mocked(writeLanternBackgroundToMountStore).mock.calls[0][0] as {
      meta?: Record<string, unknown>
      subjects?: string[]
    }
    expect(arg.meta).toEqual(expect.objectContaining({
      category: 'IMAGE',
      source: 'GENERATED',
      width: 512,
      height: 512,
      generationModel: 'grok-2-image',
      generationPrompt: expect.any(String),
      tags: [],
    }))
    // The understudy's answer is a moderation record, kept on the link.
    expect(arg.meta!.generationModeration).toBeTruthy()
    expect(arg.subjects).toEqual([CHAT])
  })

  it.each([
    ['here', new FileOpError('The document store "Lantern Backgrounds" is in a folder.', 'CONFLICT')],
    // The call to the parent process keeps an error's message and not its class.
    ['in the job child', new Error('The document store "Lantern Backgrounds" is in a folder.')],
  ])('says why the store would not take the picture, %s (L342)', async (_where, thrown) => {
    wire('on-duty', 'unmoderated')
    jest.mocked(writeLanternBackgroundToMountStore).mockRejectedValueOnce(thrown)

    const result = await executeImageGenerationTool(
      { prompt: 'a lighthouse at dusk' },
      { userId: USER, profileId: HOUSE.id, chatId: CHAT },
    )

    expect(result).toMatchObject({ success: false, code: 'STORAGE_ERROR' })
    expect(result.message).toBe('Failed to save generated image: The document store "Lantern Backgrounds" is in a folder.')
  })
})

describe('generate_image — a batch that comes back or saves only in part (L094)', () => {
  const good = { b64Json: Buffer.from('png').toString('base64'), mimeType: 'image/png' }
  const stored = (linkId: string) => ({
    storageKey: `mount-blob:lantern:${linkId}`, storedMimeType: 'image/webp', sizeBytes: 4, linkId,
  }) as never
  const draw = () => executeImageGenerationTool(
    { prompt: 'a lighthouse at dusk', count: 3 },
    { userId: USER, profileId: HOUSE.id, chatId: CHAT },
  )

  function wireAnswer(images: unknown[]) {
    const { kestrel } = wire('on-duty', 'unmoderated')
    kestrel.generateImage.mockResolvedValueOnce({ images } as never)
  }

  it('keeps the two good pictures of three, posts a notice for each, and counts the empty one', async () => {
    wireAnswer([good, { data: '', mimeType: 'image/png' }, good])
    jest.mocked(writeLanternBackgroundToMountStore)
      .mockResolvedValueOnce(stored('link-1'))
      .mockResolvedValueOnce(stored('link-3'))

    const result = await draw()

    expect(result).toMatchObject({ success: true, failed: 1 })
    expect(result.images?.map(image => image.id)).toEqual(['link-1', 'link-3'])
    expect(result.message).toContain('Successfully generated 2 image(s)')
    expect(result.message).toContain('1 more picture came back empty or could not be saved.')
    expect(postLanternImageNotification).toHaveBeenCalledTimes(2)
  })

  it('keeps the picture that was stored when the store fails for another', async () => {
    wireAnswer([good, good])
    jest.mocked(writeLanternBackgroundToMountStore)
      .mockRejectedValueOnce(new Error('disk I/O error'))
      .mockResolvedValueOnce(stored('link-2'))

    const result = await draw()

    expect(result).toMatchObject({ success: true, failed: 1 })
    expect(result.images?.map(image => image.id)).toEqual(['link-2'])
  })

  it.each([
    ['every picture is empty', [{ data: '' }, { data: '' }]],
    ['there are no pictures', []],
  ])('fails, saying so, when %s', async (_what, images) => {
    wireAnswer(images)

    const result = await draw()

    expect(result).toMatchObject({
      success: false,
      code: 'NO_PICTURES',
      message: 'The provider answered with no pictures.',
      failure: { kind: 'provider-error' },
    })
    expect(writeLanternBackgroundToMountStore).not.toHaveBeenCalled()
  })
})
