/**
 * An API key that is switched off is used by nothing, and whoever needed it is
 * told which key it was: an embedding, a background task, a picture shown to a
 * model, a model list or a probe, a stand-in, and the look-ups that ask a
 * provider about itself.
 *
 * The provider registry is the real one, filled with made-up plugins whose
 * calls are mocks; nothing here reaches a network.
 */

import { scanBundledLocalProviders } from '@/__tests__/helpers/bundled-local-providers'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { generateEmbedding } from '@/lib/embedding/embedding-service'
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key'
import { refreshCheapModel } from '@/lib/llm/cheap-model-resolver'
import { createLLMProvider } from '@/lib/llm'
import { buildFallbackChain } from '@/lib/llm/fallback'
import { refreshLocalReachability } from '@/lib/llm/local-reachability'
import { ensureLocalServerWindow } from '@/lib/llm/local-server-window'
import { resolveLearnedWindow } from '@/lib/llm/output-ceiling'
import { sendVisionRequest } from '@/lib/llm/vision-request'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { resolveProviderTarget } from '@/lib/plugins/provider-target'
import { connectionProfileBase, embeddingProfileBase, imageProfileBase } from '@/lib/profiles/kind-descriptors'
import { resolveProfileApiKey } from '@/lib/profiles/resolve-api-key'
import type { ApiKey, ConnectionProfile, EmbeddingProfile, ImageProfile } from '@/lib/schemas/types'

jest.unmock('@/lib/embedding/embedding-service')
jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(async () => undefined) }))
jest.mock('@/lib/background-jobs/activity-registry', () => ({ trackActivity: (_kind: string, fn: () => unknown) => fn() }))
jest.mock('@/lib/llm/output-ceiling', () => ({
  ...jest.requireActual('@/lib/llm/output-ceiling'),
  resolveLearnedWindow: jest.fn(async () => ({ contextWindow: null, modelListed: null })),
}))

const OFF = 'The API key "Work account" is switched off. Switch it on under API Keys, or choose another key for this profile.'

const keyRow = (id: string, over: Partial<ApiKey> = {}) =>
  ({ id, provider: 'ACME', label: 'Work account', key_value: 'not-a-real-key', isActive: true, ...over }) as unknown as ApiKey

const KEYS: Record<string, ApiKey> = {
  on: keyRow('on'),
  off: keyRow('off', { isActive: false }),
  // A label no pattern may read as a provider's answer: a 404 would end the chain.
  'off-404': keyRow('off-404', { label: 'Account 404', isActive: false }),
}

const connection = (over: Partial<ConnectionProfile> = {}) =>
  ({ id: 'p', name: 'Daily', provider: 'ACME', modelName: 'm', apiKeyId: 'off', parameters: {}, supportsImageUpload: true, ...over }) as unknown as ConnectionProfile
const embedder = { id: 'e', name: 'Recall', provider: 'ACME', modelName: 'm', apiKeyId: 'off' } as unknown as EmbeddingProfile
const painter = { id: 'i', name: 'Studio', provider: 'ACME', modelName: 'm', apiKeyId: 'off' } as unknown as ImageProfile

const sendMessage = jest.fn()
const embed = jest.fn()
const resolveDefaultModel = jest.fn()
const validateApiKey = jest.fn()
let profiles: ConnectionProfile[]
let repos: FakeRepositories

beforeEach(async () => {
  jest.clearAllMocks()
  sendMessage.mockResolvedValue({ content: 'fine', finishReason: 'stop' })
  embed.mockResolvedValue({ embedding: [0.6, 0.8], model: 'm', dimensions: 2 })
  resolveDefaultModel.mockResolvedValue('cheapest')
  validateApiKey.mockResolvedValue(true)
  const plugin = (providerName: string, runsLocally: boolean) => ({
    metadata: { providerName, displayName: providerName, legacyNames: [] },
    config: { requiresApiKey: !runsLocally, acceptsApiKey: true, requiresBaseUrl: false },
    text: { cheapModels: { defaultModel: 'm', recommendedModels: ['m'], resolveDefaultModel } },
    attachmentSupport: { supportsAttachments: true, supportedMimeTypes: ['image/png'] },
    embedding: { createProvider: () => ({ generateEmbedding: embed }) },
    validateApiKey,
  })
  await providerRegistry.initialize([plugin('ACME', false), plugin('OLLAMA', true)] as never)
  jest.mocked(createLLMProvider).mockResolvedValue({
    sendMessage,
    streamMessage: async function* (...args: unknown[]) {
      const answer = await sendMessage(...args)
      yield { content: answer.content, done: true, rawResponse: { choices: [{ finish_reason: 'stop' }] } }
    },
  } as never)
  profiles = []
  repos = useFakeRepositories({
    connections: {
      findApiKeyById: async (id) => KEYS[id] ?? null,
      findById: async (id) => profiles.find((profile) => profile.id === id) ?? null,
      findAll: async () => profiles,
    },
  })
})

beforeAll(() => scanBundledLocalProviders())
afterAll(() => providerRegistry.initialize([]))

it('is refused by name for every kind of profile', async () => {
  const off = { ok: false, reason: 'key-off', keyLabel: 'Work account' }
  await expect(resolveProfileApiKey(repos.container, connection(), connectionProfileBase)).resolves.toEqual(off)
  await expect(resolveProfileApiKey(repos.container, painter, imageProfileBase)).resolves.toEqual(off)
  await expect(resolveProfileApiKey(repos.container, embedder, embeddingProfileBase)).resolves.toEqual(off)
})

it('embeds nothing, says which key, and the jobs wait as for a missing key', async () => {
  await expect(generateEmbedding('hello', embedder)).rejects.toThrow(OFF)
  expect(embed).not.toHaveBeenCalled()
  await expect(embeddingProfileLacksKey(repos.container, embedder)).resolves.toBe(true)
})

describe('a background task', () => {
  const run = () =>
    executeCheapLLMTask(
      { provider: 'ACME', modelName: 'm', isLocal: false, connectionProfileId: 'p', contextWindow: 100_000 },
      [{ role: 'user', content: 'go' }], 'user-1', (content) => content, 'title-chat',
    )

  it('makes no call and says which key', async () => {
    profiles = [connection()]
    await expect(run()).resolves.toMatchObject({ success: false, error: expect.stringContaining(OFF) })
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('goes on to the stand-in, whatever the key is called', async () => {
    profiles = [connection({ apiKeyId: 'off-404', fallbackProfileId: 'second' }), connection({ id: 'second', apiKeyId: 'on' })]
    await expect(run()).resolves.toMatchObject({ success: true, result: 'fine' })
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })
})

it('a picture is not sent to a model, and the refusal says which key', async () => {
  const send = () =>
    sendVisionRequest({
      profile: connection(), repos: repos.container, userId: 'user-1', instruction: 'Describe it.',
      attachment: { id: 'a', filename: 'a.png', mimeType: 'image/png', size: 1 } as never,
      sampling: {}, timeoutMs: 1_000, logType: 'IMAGE_DESCRIPTION',
    })
  await expect(send()).resolves.toMatchObject({ ok: false, refusal: 'missing-api-key', detail: OFF })
  expect(sendMessage).not.toHaveBeenCalled()
})

it('a model list or a probe is refused before anything is sent', async () => {
  await expect(
    resolveProviderTarget(repos.container, { provider: 'ACME', apiKeyId: 'off' }, { keyOptional: true }),
  ).resolves.toEqual({ ok: false, status: 400, message: OFF, keyOff: true })
})

it('the one automatic stand-in is the next profile whose key is on', async () => {
  const failed = connection({ id: 'failed', apiKeyId: 'on', allowTierFallback: true })
  profiles = [failed, connection({ id: 'first', sortIndex: 1 }), connection({ id: 'next', sortIndex: 2, apiKeyId: 'on' })]
  const chain = await buildFallbackChain(failed, repos.container, {
    userId: 'user-1', purpose: 'chat', dangerous: false, needsVision: false, needsTools: false, alreadyTried: ['failed'],
  })
  expect(chain.map((one) => one.profile.id)).toEqual(['next'])
})

describe('the look-ups that ask a provider about itself send no key', () => {
  it('the cheapest model is not asked for', async () => {
    await expect(refreshCheapModel(connection())).resolves.toBeNull()
    expect(resolveDefaultModel).not.toHaveBeenCalled()
  })

  it('a local server is asked without it', async () => {
    const local = connection({ provider: 'OLLAMA', baseUrl: 'http://localhost:1' })
    await refreshLocalReachability(local)
    await ensureLocalServerWindow(local)
    expect(validateApiKey).toHaveBeenCalledTimes(1)
    expect(validateApiKey.mock.calls[0]).not.toContain('not-a-real-key')
    expect(resolveLearnedWindow).toHaveBeenCalledWith('OLLAMA', 'm', '', expect.anything())
  })
})
