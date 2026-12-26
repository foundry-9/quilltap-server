/**
 * What a Scenario Builder run is logged and accounted to (#1129).
 *
 * Only the edges are mocked (the provider, the tool slate, the
 * repositories, the price lookup): the run goes through the real one-shot loop, `streamMessage`,
 * `logLLMCall` and `accountLLMCall`, because the fault was an id made up at
 * one end and believed at the other.
 */

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(async () => ({
    streamMessage: async function* () {
      yield { content: 'A quiet square at dusk.', done: false }
      yield { content: '', done: true, usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 } }
    },
  })),
}))
// jest.setup.ts mocks the logging service for every test; the real one is the point here.
jest.mock('@/lib/services/llm-logging.service', () => jest.requireActual('@/lib/services/llm-logging.service'))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/services/cost-estimation.service', () => ({ estimateCallCost: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => null) }))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  buildTools: jest.fn(async () => ({ tools: [], modelSupportsNativeTools: true, useNativeWebSearch: false })),
}))
jest.mock('@/lib/scenario-builder/mount-pool', () => ({
  resolveScenarioBuilderMountPool: jest.fn(async () => ({
    participantMountPointIds: [],
    groupMountPointIds: [],
    projectMountPointIds: [],
    globalMountPointId: null,
    characterMountPointId: null,
  })),
}))
jest.mock('@/lib/research/brief', () => ({ buildScenarioBrief: jest.fn(async () => '') }))

import { runScenarioBuilder, type ScenarioBuilderInput } from '../scenario-builder.service'
import { getRepositories } from '@/lib/repositories/factory'
import { estimateCallCost } from '@/lib/services/cost-estimation.service'

const TALLY = { calls: 1, promptTokens: 100, completionTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }
const CHAT_ID = '3f2b8c1e-5a4d-4e6f-8b7a-9c0d1e2f3a4b'

const makeRepos = () => ({
  connections: { incrementUsage: jest.fn(async () => undefined) },
  chats: { addCallUsage: jest.fn(async () => undefined), addEstimatedCost: jest.fn(async () => undefined) },
  llmLogs: { create: jest.fn(async (row: Record<string, unknown>) => row) },
})
let repos: ReturnType<typeof makeRepos>

async function run(chat: ScenarioBuilderInput['chat']): Promise<string> {
  const controller = { enqueue: jest.fn() }
  await runScenarioBuilder(
    {
      repos: repos as never,
      userId: 'user-1',
      connectionProfile: { id: 'conn-1', provider: 'OPENAI', modelName: 'gpt-x', baseUrl: null, parameters: {} } as never,
      apiKey: 'key',
      input: { mode: 'in-world', location: 'the harbour', time: 'dusk', details: '', characterIds: [], chat },
    },
    controller,
  )
  // The log row and the accounting are written beside the stream, not awaited by it.
  await new Promise((resolve) => setTimeout(resolve, 50))
  return controller.enqueue.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes as Uint8Array)).join('')
}

beforeEach(() => {
  jest.clearAllMocks()
  repos = makeRepos()
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  jest.mocked(estimateCallCost).mockResolvedValue({ cost: 0.02, source: 'registry' } as never)
})

describe('Scenario Builder — logging and accounting', () => {
  it('without a chat: counts the call on the profile, touches no chat, logs a null chatId', async () => {
    expect(await run(null)).toContain('A quiet square at dusk.')

    expect(repos.connections.incrementUsage).toHaveBeenCalledTimes(1)
    expect(repos.connections.incrementUsage).toHaveBeenCalledWith('conn-1', expect.any(String), TALLY)
    expect(repos.chats.addCallUsage).not.toHaveBeenCalled()
    expect(repos.chats.addEstimatedCost).not.toHaveBeenCalled()
    expect(repos.llmLogs.create).toHaveBeenCalledTimes(1)
    expect(repos.llmLogs.create.mock.calls[0][0]).toMatchObject({ type: 'SCENARIO_BUILDER', chatId: null })
  })

  it('from a chat: adds the tokens and the cost to that chat and logs its id', async () => {
    expect(await run({ id: CHAT_ID })).toContain('A quiet square at dusk.')

    expect(repos.connections.incrementUsage).toHaveBeenCalledTimes(1)
    expect(repos.chats.addCallUsage).toHaveBeenCalledWith(CHAT_ID, TALLY)
    expect(repos.chats.addEstimatedCost).toHaveBeenCalledWith(CHAT_ID, 0.02, 'registry')
    expect(repos.llmLogs.create.mock.calls[0][0]).toMatchObject({ type: 'SCENARIO_BUILDER', chatId: CHAT_ID })
  })
})
