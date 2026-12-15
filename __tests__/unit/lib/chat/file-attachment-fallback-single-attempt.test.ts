/**
 * The describer's order and its single-attempt option (#657).
 *
 * The Salon's describe walks the whole chain — describer, understudy, tier
 * pick, the Concierge's uncensored vision profile — on one call, unchanged.
 * Calliope's turns pass `singleAttempt`: one describe call to the first
 * describer not yet tried, with the next one named in `describeStep`.
 */

import type { ConnectionProfile } from '@/lib/schemas/types'
import type { FileAttachment } from '@/lib/llm/base'

jest.mock('@/lib/llm/connection-profile-utils', () => ({
  profileSupportsMimeType: jest.fn(),
}))
jest.mock('@/lib/llm/plugin-factory', () => ({
  createLLMProvider: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn().mockResolvedValue(undefined),
}))

import {
  generateImageDescription,
  resolveDescriberOrder,
  resolveNextDescriber,
  type FallbackResult,
} from '@/lib/chat/file-attachment-fallback'
import { profileSupportsMimeType } from '@/lib/llm/connection-profile-utils'
import { createLLMProvider } from '@/lib/llm'
import { getInstanceSettings } from '@/lib/instance-settings'

const USER_ID = '11111111-1111-1111-1111-111111111111'

function profile(overrides: Partial<ConnectionProfile> & { id: string; name: string; modelName: string; provider: string }): ConnectionProfile {
  return {
    apiKeyId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    baseUrl: null,
    parameters: {},
    isDefault: false,
    isCheap: true,
    isDangerousCompatible: false,
    transport: 'api',
    courierDeltaMode: true,
    pseudoToolMode: 'auto',
    allowTierFallback: false,
    maxImagesPerRequest: 4,
    toolResultVerbatimTurns: 3,
    allowWebSearch: false,
    useNativeWebSearch: false,
    allowToolUse: true,
    supportsImageUpload: true,
    tags: [],
    sortIndex: 0,
    chatCallCount: 0,
    chatPromptTokens: 0,
    chatCompletionTokens: 0,
    chatCacheReadTokens: 0,
    chatCacheWriteTokens: 0,
    automaticCallCount: 0,
    automaticPromptTokens: 0,
    automaticCompletionTokens: 0,
    automaticCacheReadTokens: 0,
    automaticCacheWriteTokens: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  } as ConnectionProfile
}

// Invented profiles: the describer has an understudy and allows a tier pick;
// the uncensored vision profile stands behind them.
const understudy = profile({ id: '77777777-7777-7777-7777-777777777777', name: 'Lamplighter', provider: 'OPENAI', modelName: 'understudy-model', sortIndex: 1 })
const tierPick = profile({ id: '88888888-8888-8888-8888-888888888888', name: 'Brass Owl', provider: 'GOOGLE', modelName: 'tier-model', sortIndex: 2 })
const uncensored = profile({ id: '55555555-5555-5555-5555-555555555555', name: 'Night Desk', provider: 'OPENROUTER', modelName: 'uncensored-model', isDangerousCompatible: true, sortIndex: 3 })
const describer = profile({
  id: '44444444-4444-4444-4444-444444444444',
  name: 'Quill Eye',
  provider: 'OPENAI',
  modelName: 'describer-model',
  fallbackProfileId: understudy.id,
  allowTierFallback: true,
})
const all = [describer, understudy, tierPick, uncensored]

const repos = {
  connections: {
    findById: jest.fn(async (id: string) => all.find(p => p.id === id) ?? null),
    findAll: jest.fn(async () => all),
    findApiKeyById: jest.fn(async () => ({ key_value: 'sk-test' })),
  },
  docMountFileLinks: { findByIdsWithContent: jest.fn(async () => []) },
  docMountLinkMeta: { findByLinkIds: jest.fn(async () => new Map()) },
  docMountLinkAliases: { findLegacyFileIdsByLinkId: jest.fn(async () => []) },
  chats: { findById: jest.fn(async () => null) },
}

const picture: FileAttachment = {
  id: 'picture-1',
  filepath: 'Calliope/screen.webp',
  filename: 'screen.webp',
  mimeType: 'image/webp',
  size: 2048,
}

const REFUSAL = { content: 'I cannot describe this image.', finishReason: 'stop', usage: { promptTokens: 812, completionTokens: 8, totalTokens: 820 } }
const DESCRIPTION = {
  content: 'A settings page: a dark sidebar on the left, a pale card with low-contrast grey text in the middle.',
  finishReason: 'stop',
  usage: { promptTokens: 812, completionTokens: 30, totalTokens: 842 },
}

let sendMessage: jest.Mock
const modelsAsked = () => sendMessage.mock.calls.map(call => (call[0] as { model: string }).model)

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue({
    imageDescriptionProfileId: describer.id,
    conciergeSettings: { enabled: true, uncensoredVisionProfileId: uncensored.id },
  } as never)
  jest.mocked(profileSupportsMimeType).mockReturnValue(true)
  sendMessage = jest.fn().mockResolvedValue(REFUSAL)
  jest.mocked(createLLMProvider).mockReturnValue({ sendMessage } as never)
})

describe('the Salon describe (no option): the full chain, unchanged', () => {
  it('asks the describer, its understudy, the tier pick, then the uncensored profile, in one call', async () => {
    const result = await generateImageDescription(picture, repos, USER_ID)
    expect(modelsAsked()).toEqual(['describer-model', 'understudy-model', 'tier-model', 'uncensored-model'])
    expect(result.type).toBe('unsupported')
    expect(result.processingMetadata?.describeStep).toBeUndefined()
  })

  it('stops at the first describer that answers', async () => {
    sendMessage.mockResolvedValueOnce(REFUSAL).mockResolvedValueOnce(DESCRIPTION)
    const result = await generateImageDescription(picture, repos, USER_ID)
    expect(modelsAsked()).toEqual(['describer-model', 'understudy-model'])
    expect(result.type).toBe('image_description')
  })
})

describe('resolveDescriberOrder', () => {
  it('lists the chain the Salon walks, each profile once, and calls no provider', async () => {
    const order = await resolveDescriberOrder(repos, USER_ID)
    expect(order.map(p => p.id)).toEqual([describer.id, understudy.id, tierPick.id, uncensored.id])
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('leaves out the uncensored profile while the Concierge is off duty', async () => {
    jest.mocked(getInstanceSettings).mockResolvedValue({
      imageDescriptionProfileId: describer.id,
      conciergeSettings: { enabled: false, uncensoredVisionProfileId: uncensored.id },
    } as never)
    const order = await resolveDescriberOrder(repos, USER_ID)
    expect(order.map(p => p.id)).not.toContain(uncensored.id)
  })

  it('names the first describer not yet tried', async () => {
    expect((await resolveNextDescriber(repos, USER_ID, { tried: [] }))?.id).toBe(describer.id)
    expect((await resolveNextDescriber(repos, USER_ID, { tried: [describer.id] }))?.id).toBe(understudy.id)
    expect(await resolveNextDescriber(repos, USER_ID, { tried: all.map(p => p.id) })).toBeNull()
  })
})

describe('singleAttempt (Calliope)', () => {
  it('makes exactly one describe call and names the next provider on failure', async () => {
    const result = await generateImageDescription(picture, repos, USER_ID, { singleAttempt: { tried: [] } })
    expect(modelsAsked()).toEqual(['describer-model'])
    expect(result.type).toBe('unsupported')
    expect(result.processingMetadata?.describeStep).toEqual({ attemptedProfileId: describer.id, nextProfileId: understudy.id })
  })

  it('goes to the next provider only on the second Send', async () => {
    const result = await generateImageDescription(picture, repos, USER_ID, { singleAttempt: { tried: [describer.id] } })
    expect(modelsAsked()).toEqual(['understudy-model'])
    expect(result.processingMetadata?.describeStep).toEqual({ attemptedProfileId: understudy.id, nextProfileId: tierPick.id })
  })

  it('reaches the uncensored profile only after every describer before it was tried', async () => {
    const result = await generateImageDescription(picture, repos, USER_ID, {
      singleAttempt: { tried: [describer.id, understudy.id, tierPick.id] },
    })
    expect(modelsAsked()).toEqual(['uncensored-model'])
    expect(result.processingMetadata?.describeStep).toEqual({ attemptedProfileId: uncensored.id, nextProfileId: null })
  })

  it('calls no one when every describer has been tried', async () => {
    const result = await generateImageDescription(picture, repos, USER_ID, { singleAttempt: { tried: all.map(p => p.id) } })
    expect(sendMessage).not.toHaveBeenCalled()
    expect(result.type).toBe('unsupported')
    expect(result.processingMetadata?.describeStep).toEqual({ attemptedProfileId: null, nextProfileId: null })
  })

  it('returns the description when the one describer answers', async () => {
    sendMessage.mockResolvedValueOnce(DESCRIPTION)
    const result = await generateImageDescription(picture, repos, USER_ID, { singleAttempt: { tried: [] } })
    expect(modelsAsked()).toEqual(['describer-model'])
    expect(result.type).toBe('image_description')
    expect(result.imageDescription).toContain('settings page')
  })

  it('reuses a description this request already made, calling no one', async () => {
    const made: FallbackResult = { type: 'image_description', imageDescription: 'already described', processingMetadata: { originalFilename: 'screen.webp', originalMimeType: 'image/webp' } }
    const result = await generateImageDescription(picture, repos, USER_ID, {
      singleAttempt: { tried: [] },
      described: new Map([[picture.id, made]]),
    })
    expect(sendMessage).not.toHaveBeenCalled()
    expect(result).toBe(made)
  })
})
