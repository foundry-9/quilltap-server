/**
 * `streamMessage` is the door every tool-carrying surface sends through
 * (Salon turns and their tool loops, the consoles, the help chat, Carina,
 * one-shot loops, storyteller bids). It measures each request against the
 * window of the profile it is sent on (#771): a request that fits goes out
 * as built, tool results are shortened to make one fit, and a request that
 * still does not fit is refused before any provider is called.
 */

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) }
})

const logLLMCall = jest.fn(async (..._args: unknown[]) => null)
jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: (...args: unknown[]) => logLLMCall(...args),
}))

jest.mock('@/lib/chat/tool-executor', () => ({
  detectToolCalls: () => [],
}))

const providerStream = jest.fn()
const createLLMProvider = jest.fn(async () => ({
  streamMessage: (params: unknown) => providerStream(params),
}))
jest.mock('@/lib/llm', () => ({
  createLLMProvider: (...args: unknown[]) => createLLMProvider(...(args as [])),
}))

import { streamMessage, type StreamOptions } from '@/lib/services/chat-message/streaming.service'
import { ContextWindowExceededError } from '@/lib/services/chat-message/turn-fit'
import { computeHardInputLimit } from '@/lib/llm/model-context-data'

const WINDOW = 8192
const text = (tokens: number) => 'word '.repeat(tokens)

const options = (messages: StreamOptions['messages']): StreamOptions => ({
  messages,
  connectionProfile: {
    id: 'profile-1',
    name: 'Local',
    userId: 'user-1',
    provider: 'OLLAMA',
    modelName: 'qwen-mini',
    baseUrl: null,
    maxContext: WINDOW,
  } as unknown as StreamOptions['connectionProfile'],
  apiKey: '',
  modelParams: {},
  tools: [],
  useNativeWebSearch: false,
  userId: 'user-1',
  chatId: 'chat-1',
  logType: 'BRAHMA_CONSOLE' as never,
})

async function drain(gen: AsyncGenerator<unknown>): Promise<void> {
  for await (const _chunk of gen) { /* read to the end */ }
}

describe('streamMessage: the context-window door (#771)', () => {
  beforeEach(() => {
    logLLMCall.mockClear()
    createLLMProvider.mockClear()
    providerStream.mockReset()
    providerStream.mockImplementation(async function* () {
      yield { content: 'Done.', done: true }
    })
  })

  it('sends a request that fits as it was built', async () => {
    const messages = [{ role: 'system', content: text(300) }, { role: 'user', content: 'Good evening.' }]
    await drain(streamMessage(options(messages)))
    expect(providerStream).toHaveBeenCalledTimes(1)
    expect(providerStream.mock.calls[0][0].messages.map((m: { content: string }) => m.content)).toEqual(messages.map(m => m.content))
  })

  it('refuses a request past the hard limit and calls no provider', async () => {
    const messages = [
      { role: 'system', content: text(computeHardInputLimit(WINDOW) + 800) },
      { role: 'user', content: 'Good evening.' },
    ]
    await expect(drain(streamMessage(options(messages)))).rejects.toBeInstanceOf(ContextWindowExceededError)
    expect(providerStream).not.toHaveBeenCalled()
    // Nothing was asked of a model, so there is no call to log.
    expect(logLLMCall).not.toHaveBeenCalled()
  })

  it('shortens a tool result so a tool loop\'s next request fits, and sends that', async () => {
    const messages = [
      { role: 'system', content: text(300) },
      { role: 'user', content: 'Read the ledger.' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', type: 'function' as const, function: { name: 'doc_read_file', arguments: '{}' } }] },
      { role: 'tool', content: text(9000), toolCallId: 'c1', name: 'doc_read_file' },
    ]
    await drain(streamMessage(options(messages)))
    expect(providerStream).toHaveBeenCalledTimes(1)
    const sent = providerStream.mock.calls[0][0].messages as Array<{ role: string; content: string; toolCallId?: string }>
    expect(sent[3].toolCallId).toBe('c1')
    expect(sent[3].content.length).toBeLessThan(messages[3].content.length)
    expect(sent[3].content).toContain('Shortened by Quilltap')
    // The loop's own slate keeps the whole result.
    expect(messages[3].content).toBe(text(9000))
  })
})
