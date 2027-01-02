/**
 * Seven services that call a model by a connection profile: when the key the
 * profile names is gone, or switched off, no provider is called, and the
 * person is told which of the two it was. A key that could not be read is
 * neither.
 */

import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream'
import { createLLMProvider } from '@/lib/llm'
import { lookupModelFacts } from '@/lib/llm/model-catalog'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import type { ApiKey, Character, ChatMetadata, ConnectionProfile } from '@/lib/schemas/types'
import { runAIImportStreaming } from '@/lib/services/ai-import.service'
import { autoConfigureProfile } from '@/lib/services/auto-configure.service'
import { runCarinaQuery } from '@/lib/services/carina/carina.service'
import { runCharacterOptimizer } from '@/lib/services/character-optimizer.service'
import { runCharacterWizardStreaming } from '@/lib/services/character-wizard.service'
import { resolveRespondingParticipant } from '@/lib/services/chat-message/participant-resolver.service'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import { resolveTurnApiKey } from '@/lib/services/chat-message/turn-preparation.service'
import { generateExternalPrompt } from '@/lib/services/external-prompt-generator.service'
import { isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn(() => true) }))
// Everything here is reached by a model call alone, except the key itself.
jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: jest.fn(),
}))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(async () => null) }))
jest.mock('@/lib/tools/handlers/web-search-handler', () => ({
  ...jest.requireActual('@/lib/tools/handlers/web-search-handler'),
  isWebSearchConfigured: jest.fn(),
}))
jest.mock('@/lib/llm/model-catalog', () => ({ lookupModelFacts: jest.fn(), resolveNativeToolSupport: jest.fn(async () => ({ supportsNativeTools: true })) }))
jest.mock('@/lib/llm/pricing-fetcher', () => ({
  findOpenRouterPublicModel: jest.fn(async () => null),
  findOpenRouterPublicSiblings: jest.fn(async () => []),
}))
jest.mock('@/lib/plugins/provider-validation', () => jest.requireActual('@/lib/plugins/provider-validation'))

const OFF = 'The API key "Work account" is switched off.'
const GONE = 'API key not found'

const profile = {
  id: 'p', name: 'Daily', provider: 'ACME', modelName: 'm', apiKeyId: 'k', parameters: {}, transport: 'api',
} as unknown as ConnectionProfile
const character = {
  id: 'ada', name: 'Ada Marsh', canBeCarina: true, controlledBy: 'llm', defaultConnectionProfileId: 'p', createdAt: '2026-01-01T00:00:00.000Z',
  scenarios: [], aliases: [], systemPrompts: [{ id: 'sp', name: 'Default', content: 'You are Ada.' }], physicalDescription: null,
} as unknown as Character
const chat = {
  id: 'chat', participants: [{ id: 'seat', type: 'CHARACTER', characterId: 'ada', controlledBy: 'llm', status: 'active', connectionProfileId: 'p' }],
  imageProfileId: null, projectId: null,
} as unknown as ChatMetadata

const keyOff = { id: 'k', provider: 'ACME', label: 'Work account', key_value: 'not-a-real-key', isActive: false } as unknown as ApiKey

let repos: FakeRepositories
const sendMessage = jest.fn(async () => ({ content: '{}', finishReason: 'stop' }))

/** What a service told the person, from its events, its answer or what it threw. */
type Said = string
async function streamed(run: (hear: (event: { type: string; error?: string }) => void) => Promise<unknown>): Promise<Said> {
  const errors: string[] = []
  await run((event) => void (event.error && errors.push(event.error))).catch((error: Error) => errors.push(error.message))
  return errors.join('\n')
}

const SERVICES: Record<string, () => Promise<Said>> = {
  'Summon From Lore': () =>
    streamed((hear) =>
      runAIImportStreaming({ profileId: 'p', sourceFileIds: [], sourceText: 'Ada keeps bees.', includeMemories: false, includeChats: false }, 'u', repos.container, hear)),
  'the AI Wizard': () =>
    streamed((hear) =>
      runCharacterWizardStreaming(
        { primaryProfileId: 'p', sourceType: 'skip', characterName: 'Ada', existingData: {}, background: 'Bees.', fieldsToGenerate: ['title'] } as never, 'u', repos.container, hear as never)),
  'Refine from Memories': () =>
    streamed((hear) =>
      runCharacterOptimizer('ada', 'p', 'u', repos.container, hear as never, { useMemories: false, instructions: 'She has moved to Bath.' } as never)),
  'the standalone prompt': () =>
    generateExternalPrompt('ada', { connectionProfileId: 'p', systemPromptId: 'sp', maxTokens: 1000 }, 'u', repos.container)
      .then((answer) => answer.error ?? '', (error: Error) => error.message),
  'Auto-Configure': () =>
    autoConfigureProfile({ provider: 'ACME', modelName: 'm' }, 'u').then(() => '', (error: Error) => error.message),
  'Carina': async () => {
    const result = await runCarinaQuery({ userId: 'u', chatId: 'chat', characterName: 'Ada Marsh', question: 'Well?', whisper: false, askerParticipantId: null } as never)
    return result.ok ? '' : result.error.detail ?? ''
  },
  'a turn in the Salon': async () => {
    const seat = await resolveRespondingParticipant(repos.container, chat)
    return resolveTurnApiKey(seat.connectionProfile, seat.apiKey, seat.apiKeyFailure).failure ?? ''
  },
}

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([
    {
      metadata: { providerName: 'ACME', displayName: 'Acme', legacyNames: [] },
      // It takes a key and can do without: the case where a lost key goes unnoticed.
      config: { requiresApiKey: false, acceptsApiKey: true, requiresBaseUrl: false },
      text: {},
    },
  ] as never)
  jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage, ...streamingProvider(sendMessage) } as never)
  jest.mocked(streamMessage).mockImplementation(async function* () {
    yield { content: 'Well.' }
    yield { done: true }
  } as never)
  jest.mocked(isWebSearchConfigured).mockResolvedValue(false)
  jest.mocked(lookupModelFacts).mockResolvedValue({ sources: {} })
  repos = useFakeRepositories({
    connections: {
      findById: async () => profile,
      findDefault: async () => profile,
      findAll: async () => [profile],
      findApiKeyById: async () => null,
    },
    characters: { findById: async () => character, findAll: async () => [character], findByIds: async () => [character] },
    chats: { findById: async () => chat, getMessages: async () => [], update: async () => chat },
    wardrobe: { findByCharacterId: async () => [] },
  })
})

afterAll(() => providerRegistry.initialize([]))

describe.each(Object.keys(SERVICES))('%s', (name) => {
  const nothingWasSent = () => {
    expect(sendMessage).not.toHaveBeenCalled()
    expect(streamMessage).not.toHaveBeenCalled()
  }

  it('calls no provider when the key is gone, and says so', async () => {
    expect(await SERVICES[name]!()).toContain(GONE)
    nothingWasSent()
  })

  it('calls no provider when the key is switched off, and names it', async () => {
    repos.mocks.connections.findApiKeyById.mockResolvedValue(keyOff)
    expect(await SERVICES[name]!()).toContain(OFF)
    nothingWasSent()
  })

  it('never takes a key it could not read for one that is gone or off', async () => {
    repos.failReads('connections', 'findApiKeyById')
    const said = await SERVICES[name]!()
    expect(said).not.toBe('')
    expect(said).not.toContain(GONE)
    expect(said).not.toContain('switched off')
    nothingWasSent()
  })
})

it('Auto-Configure makes no repair call when the key is gone by then', async () => {
  repos.mocks.connections.findApiKeyById.mockResolvedValueOnce({ ...keyOff, isActive: true }).mockResolvedValue(null)
  sendMessage.mockResolvedValue({ content: 'I had rather not.', finishReason: 'stop' })
  await expect(autoConfigureProfile({ provider: 'ACME', modelName: 'm' }, 'u')).rejects.toThrow('could not find')
  expect(sendMessage).toHaveBeenCalledTimes(1)
})
