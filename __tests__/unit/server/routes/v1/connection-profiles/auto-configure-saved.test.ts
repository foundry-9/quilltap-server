/**
 * Auto-Configure run on a saved profile keeps what the person chose there: the
 * Uncensored mark, and a temperature and Top P changed from the values the form
 * starts with. The route and the service are the real ones; the catalog, the
 * model and the rows are stand-ins.
 */

import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { getServerSession } from '@/lib/auth/session'
import { createLLMProvider } from '@/lib/llm'
import { lookupModelFacts } from '@/lib/llm/model-catalog'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { POST } from '@/server/routes/v1/connection-profiles/[id]/route'

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))
jest.mock('@/lib/llm/model-catalog', () => ({ lookupModelFacts: jest.fn() }))
jest.mock('@/lib/llm/pricing-fetcher', () => ({
  findOpenRouterPublicModel: jest.fn(async () => null),
  findOpenRouterPublicSiblings: jest.fn(async () => []),
}))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(async () => null) }))
jest.mock('@/lib/tools/handlers/web-search-handler', () => ({
  executeWebSearchTool: jest.fn(),
  formatWebSearchResults: jest.fn(),
  isWebSearchConfigured: jest.fn(async () => false),
}))

const ID = '11111111-1111-4111-8111-111111111111'
const CATALOG = { kind: 'provider-catalog' as const, label: 'a catalog' }

const ANSWER = { maxContext: 1, maxTokens: 1, temperature: 0.9, topP: 0.95, isDangerousCompatible: true, capability: null }

let repos: FakeRepositories

/** Run Auto-Configure on a saved profile; `answers` says whether any model does. */
async function run(saved: Partial<ConnectionProfile>, answers: boolean) {
  const row = {
    id: ID, name: 'Harbour', provider: 'OPENAI', modelName: 'm-1', transport: 'api', apiKeyId: 'key-1', baseUrl: null,
    pseudoToolMode: 'auto', isDangerousCompatible: false, parameters: {}, tags: [], ...saved,
  } as unknown as ConnectionProfile
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    connections: {
      findById: async () => row,
      findAll: async () => [row],
      findDefault: async () => (answers ? row : null),
      findApiKeyById: async () => ({ id: 'key-1', provider: 'OPENAI', label: 'Key', isActive: true, key_value: 'invented' }) as never,
      update: async (_id, patch) => ({ ...row, ...patch }),
    },
  })
  const response = await POST(
    new Request(`http://localhost:3000/api/v1/connection-profiles/${ID}?action=auto-configure`, { method: 'POST' }),
    { params: Promise.resolve({ id: ID }) },
  )
  expect(response.status).toBe(200)
  expect(repos.mocks.connections.update).toHaveBeenCalledTimes(1)
  return { body: await response.json(), written: repos.mocks.connections.update.mock.calls[0][1] }
}

beforeEach(() => {
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' }, expires: '2099-01-01T00:00:00.000Z' } as never)
  jest.mocked(lookupModelFacts).mockResolvedValue({
    maxContext: 200_000, maxTokens: 8_192, sources: { maxContext: CATALOG, maxTokens: CATALOG },
  })
  // Whichever of the two ways the service asks, the answer is the same.
  const sendMessage = async () => ({ content: JSON.stringify(ANSWER), finishReason: 'stop' })
  jest.mocked(createLLMProvider).mockResolvedValue({ sendMessage, ...streamingProvider(sendMessage) } as never)
})

describe('POST /api/v1/connection-profiles/[id]?action=auto-configure', () => {
  it('keeps the mark and the sampling when the limits are known and no model answers', async () => {
    const { body, written } = await run({ isDangerousCompatible: true, parameters: { temperature: 0.4, top_p: 0.5 } }, false)

    expect(written).not.toHaveProperty('isDangerousCompatible')
    expect(written).toMatchObject({ maxContext: 200_000, maxTokens: 8_192 })
    expect(written.parameters).toEqual({ temperature: 0.4, top_p: 0.5, max_tokens: 8_192 })
    expect(body.profile).toMatchObject({ isDangerousCompatible: true, parameters: { temperature: 0.4, top_p: 0.5 } })
    expect(body.keptSettings).toEqual(['temperature', 'topP', 'isDangerousCompatible'])
  })

  it('leaves empty sampling empty when no model answers', async () => {
    const { body, written } = await run({}, false)

    expect(written.parameters).toEqual({ max_tokens: 8_192 })
    expect(body.keptSettings).toEqual([])
  })

  it('fills in empty sampling from a model that answers, and only reports its view of the mark', async () => {
    const { body, written } = await run({}, true)

    expect(written.parameters).toEqual({ temperature: 0.9, top_p: 0.95, max_tokens: 8_192 })
    expect(written).not.toHaveProperty('isDangerousCompatible')
    expect(body.autoConfigureResult.isDangerousCompatible).toBe(true)
    expect(body.keptSettings).toEqual(['isDangerousCompatible'])
  })

  it('replaces the starting values of the form with the figures of a model that answers', async () => {
    const { body, written } = await run({ parameters: { temperature: 1, top_p: 1 } }, true)

    expect(written.parameters).toEqual({ temperature: 0.9, top_p: 0.95, max_tokens: 8_192 })
    expect(body.keptSettings).toEqual(['isDangerousCompatible'])
  })

  it('keeps a changed temperature and names it, and replaces a Top P at its starting value', async () => {
    const { body, written } = await run({ parameters: { temperature: 0.4, top_p: 1 } }, true)

    expect(written.parameters).toEqual({ temperature: 0.4, top_p: 0.95, max_tokens: 8_192 })
    expect(body.keptSettings).toEqual(['temperature', 'isDangerousCompatible'])
  })

  it('leaves the starting values alone, and does not name them, when no model answers', async () => {
    const { body, written } = await run({ parameters: { temperature: 1, top_p: 1 } }, false)

    expect(written.parameters).toEqual({ temperature: 1, top_p: 1, max_tokens: 8_192 })
    expect(body.keptSettings).toEqual([])
  })
})
