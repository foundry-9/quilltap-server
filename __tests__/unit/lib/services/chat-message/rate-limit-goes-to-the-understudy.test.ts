/**
 * A provider that says "too many tokens a minute" is rate-limiting: the turn
 * goes to its fallback models, and nobody apologises for a message too long.
 * The primary stream, the recovery and the reading of errors are the real ones.
 */

import type { StreamingState } from '@/lib/services/chat-message/types'
import { runPrimaryStream } from '@/lib/services/chat-message/primary-stream.service'
import { fakeRepositories } from '../../../../helpers/fake-repositories'

const attemptHardErrorFailover = jest.fn()
jest.mock('@/lib/services/chat-message/provider-failover.service', () => ({
  attemptHardErrorFailover: (...args: unknown[]) => attemptHardErrorFailover(...args),
}))
const provider = jest.fn()
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: async function* (request: unknown) { throw provider(request) },
}))

const RATE_LIMITED = Object.assign(new Error('the request would exceed the maximum tokens'), { status: 429, type: 'rate_limit_error' })
const TOO_LONG = Object.assign(new Error('prompt is too long: 210000 tokens > 200000 maximum'), { status: 400 })

function turn(chatType: 'salon' | 'autonomous', profile: object = { provider: 'ANTHROPIC', modelName: 'm' }) {
  const addMessage = jest.fn()
  const run = runPrimaryStream({
    repos: fakeRepositories({ chats: { addMessage, findById: async () => null } }).container, chatId: 'chat-1', userId: 'u', chat: { id: 'chat-1', chatType, isPaused: false, participants: [] },
    character: { id: 'c', name: 'Ada' }, characterParticipant: { id: 'seat-ada' }, isMultiCharacter: true, userParticipantId: null,
    formattedMessages: [{ role: 'user', content: 'Good evening.' }], modelParams: {}, actualTools: [], useNativeWebSearch: false,
    resolvedToolMode: 'none', attachedFiles: [], originalMessage: 'Good evening.', conciergePolicy: {}, isDangerousRouted: false,
    streaming: { fullResponse: '', effectiveProfile: profile, effectiveApiKey: '', hasStartedStreaming: false, routeFailures: [], routeVia: 'primary' } as unknown as StreamingState,
    controller: { enqueue: jest.fn() }, encoder: new TextEncoder(), preservePartialOnError: jest.fn(), preGeneratedAssistantMessageId: 'm-1',
  } as never)
  return { run, addMessage }
}

beforeEach(() => {
  jest.clearAllMocks()
  attemptHardErrorFailover.mockResolvedValue({ recovered: false, attempts: [], tierPickWasOffered: false })
})

it('goes to the fallback models, and saves no apology', async () => {
  provider.mockReturnValue(RATE_LIMITED)
  attemptHardErrorFailover.mockResolvedValue({ recovered: true, attempts: [], tierPickWasOffered: false })
  const { run, addMessage } = turn('salon')
  expect((await run).earlyReturn).toBeUndefined()
  expect(attemptHardErrorFailover).toHaveBeenCalledWith(expect.objectContaining({ error: RATE_LIMITED }))
  expect(addMessage).not.toHaveBeenCalled()
})

describe('a message that is too long, when the model cannot be asked for its own words', () => {
  it('is answered with the fixed text in a chat', async () => {
    provider.mockReturnValue(TOO_LONG)
    const { run, addMessage } = turn('salon')
    expect((await run).earlyReturn).toMatchObject({ hasContent: true })
    expect(addMessage).toHaveBeenCalledWith('chat-1', expect.objectContaining({ recoveryType: 'token_limit_static' }))
  })

  it('asks an Ollama model at the window its profile states, so it is not loaded again at another', async () => {
    provider.mockReturnValue(TOO_LONG)
    await turn('salon', { provider: 'OLLAMA', modelName: 'm', maxContext: 32768, parameters: { temperature: 0.2 } }).run
    expect(provider).toHaveBeenLastCalledWith(expect.objectContaining({ modelParams: { num_ctx: 32768, temperature: 0.7, maxTokens: 5000 } }))
  })

  it('fails the turn in an autonomous room, so the room stops', async () => {
    provider.mockReturnValue(TOO_LONG)
    const { run, addMessage } = turn('autonomous')
    await expect(run).rejects.toBe(TOO_LONG)
    expect(addMessage).not.toHaveBeenCalled()
  })
})
