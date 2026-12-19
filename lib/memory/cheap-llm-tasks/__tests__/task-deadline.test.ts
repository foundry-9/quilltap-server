/**
 * Regression test: a cheap-LLM task must abandon a provider that accepts the
 * request and then never answers.
 *
 * Provider SDKs default to a 10-minute request timeout. Because several cheap
 * tasks (the memory recap especially) are awaited inline on a user-visible
 * turn, a stalled provider used to freeze the turn for the full 600s with no
 * log output — observed in the wild as a 622,451ms memory recap against a call
 * that normally takes ~9s.
 */

import {
  executeCheapLLMTask,
  CHEAP_LLM_TASK_TIMEOUT_MS,
  CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS,
  CHEAP_LLM_TASK_TIMEOUT_LOCAL_MS,
  CHEAP_LLM_STREAM_CEILING_MS,
} from '../core-execution'
import { answerAsStream } from '@/__tests__/helpers/cheap-llm-stream'
import { extractMemorySearchKeywords } from '../../recall/query'
import { createLLMProvider } from '@/lib/llm'
import { getApiKeyForCheapLLMSelection } from '@/lib/services/api-key.service'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import type { LLMMessage } from '@/lib/llm/base'

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))
jest.mock('@/lib/services/api-key.service', () => ({ getApiKeyForCheapLLMSelection: jest.fn() }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn().mockResolvedValue(undefined) }))

const mockCreateProvider = jest.mocked(createLLMProvider)
const mockGetApiKey = jest.mocked(getApiKeyForCheapLLMSelection)

const sendMessage = jest.fn()
// A background attempt is read as a stream, an interactive one as a plain
// request: the stream is the same stubbed answer as one chunk, so a
// `sendMessage` that never settles is a stream that never sends a first chunk.
const streamMessage = (...args: unknown[]) => answerAsStream(sendMessage(...args))

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  mockGetApiKey.mockResolvedValue('key-123')
  mockCreateProvider.mockResolvedValue({ sendMessage, streamMessage } as never)
})

afterEach(() => {
  jest.useRealTimers()
})

const MESSAGES: LLMMessage[] = [{ role: 'user', content: 'hi' }]

const REMOTE: CheapLLMSelection = {
  provider: 'DEEPSEEK',
  modelName: 'deepseek-v4-flash',
  connectionProfileId: 'p1',
  isLocal: false,
}

const LOCAL: CheapLLMSelection = {
  provider: 'OLLAMA',
  modelName: 'qwen3',
  connectionProfileId: 'p2',
  isLocal: true,
}

it('abandons a remote provider that never answers, instead of waiting on the SDK', async () => {
  sendMessage.mockReturnValue(new Promise(() => {})) // accepted, never answers

  const task = executeCheapLLMTask(REMOTE, MESSAGES, 'user-1', (c) => c, 'memory-recap-summarization')

  // Two budgets, because a timeout now buys one more attempt at a fresh socket
  // before the pass is given up as lost (bug 107). Both are abandoned here.
  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
  const result = await task

  expect(sendMessage).toHaveBeenCalledTimes(2)
  expect(result.success).toBe(false)
  expect(result.error).toContain('never sent a first chunk')
  // Named as a pass that never happened, so the job that asked for it can fail
  // rather than report a clean finish over the hole.
  expect(result.timedOut).toBe(true)
})

it('recovers when the retry at a fresh socket answers', async () => {
  sendMessage
    .mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce({ content: 'a recap', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })

  const task = executeCheapLLMTask(REMOTE, MESSAGES, 'user-1', (c) => c, 'memory-recap-summarization')

  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
  const result = await task

  expect(sendMessage).toHaveBeenCalledTimes(2)
  expect(result.success).toBe(true)
  expect(result.result).toBe('a recap')
})

it('does not abandon a call that finishes inside the budget', async () => {
  sendMessage.mockResolvedValue({
    content: 'a recap',
    usage: { promptTokens: 511, completionTokens: 410, totalTokens: 921 },
  })

  const task = executeCheapLLMTask(REMOTE, MESSAGES, 'user-1', (c) => c, 'memory-recap-summarization')

  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
  const result = await task

  expect(result.success).toBe(true)
  expect(result.result).toBe('a recap')
})

it('gives local providers the longer budget — slow is not the same as stalled', async () => {
  let settle: (value: unknown) => void = () => {}
  sendMessage.mockReturnValue(new Promise((resolve) => { settle = resolve }))

  const task = executeCheapLLMTask(LOCAL, MESSAGES, 'user-1', (c) => c, 'summarize-chat')

  // Past the remote budget, a local call is still considered healthy.
  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
  settle({ content: 'slow but fine', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })

  const result = await task
  expect(result.success).toBe(true)
  expect(result.result).toBe('slow but fine')
})

it('hands the provider the stream ceiling on a background attempt, remote or local', async () => {
  sendMessage.mockResolvedValue({ content: 'ok', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })

  await executeCheapLLMTask(REMOTE, MESSAGES, 'user-1', (c) => c, 'title-chat')
  await executeCheapLLMTask(LOCAL, MESSAGES, 'user-1', (c) => c, 'title-chat')

  // Not the first-chunk wait: some providers hold a stream's whole body to
  // `requestTimeoutMs`, and a long answer still arriving must not be cut there.
  expect(sendMessage.mock.calls[0][0].requestTimeoutMs).toBe(CHEAP_LLM_STREAM_CEILING_MS)
  expect(sendMessage.mock.calls[1][0].requestTimeoutMs).toBe(CHEAP_LLM_STREAM_CEILING_MS)
})

it('does not abandon a background answer that keeps arriving past the first-chunk wait', async () => {
  // The defect this budget replaced: a long answer from a model that reasons
  // first was cut off at a wall-clock limit while it was still being sent.
  const slow = async function* () {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 30_000))
      yield { content: `${i}`, done: false }
    }
    yield { content: '', done: true, usage: { promptTokens: 1, completionTokens: 6, totalTokens: 7 } }
  }
  mockCreateProvider.mockResolvedValue({ sendMessage, streamMessage: slow } as never)

  const task = executeCheapLLMTask(REMOTE, MESSAGES, 'user-1', (c) => c, 'memory-extraction-other')
  await jest.advanceTimersByTimeAsync(2 * CHEAP_LLM_TASK_TIMEOUT_MS + 1)
  const result = await task

  expect(result.success).toBe(true)
  expect(result.result).toBe('012345')
})

it('eventually abandons a local provider too', async () => {
  sendMessage.mockReturnValue(new Promise(() => {}))

  const task = executeCheapLLMTask(LOCAL, MESSAGES, 'user-1', (c) => c, 'summarize-chat')

  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_LOCAL_MS + 1)
  await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_LOCAL_MS + 1)
  const result = await task

  expect(result.success).toBe(false)
  expect(result.error).toContain('never sent a first chunk')
})

/**
 * Bug 115. The interactive tier is not a smaller number for its own sake — it
 * is the whole of what an operator watching an empty composer experiences when
 * the cheap route stalls. A pass that keeps the background tier by omission
 * costs 90s, and then 90s again for the retry a background pass is entitled to.
 *
 * `extractMemorySearchKeywords` is the case that got it wrong: it serves the
 * proactive pre-compute pass (nobody waiting, `background`) and the
 * `context-manager` dynamic-head fallback (turn blocked, `interactive`) from
 * one function, so the tier has to come from the caller and the caller has to
 * remember to send it.
 */
describe('the interactive tier, on the call that is awaited inside a turn', () => {
  const DISTILL = [{ role: 'user' as const, content: 'the mission today' }]

  const distill = (latency?: 'background' | 'interactive') =>
    extractMemorySearchKeywords(
      DISTILL, 'Amy', REMOTE, 'user-1', 'chat-1', 'char-1', undefined, latency,
    )

  it('abandons at the interactive budget, not the background one', async () => {
    sendMessage.mockReturnValue(new Promise(() => {}))

    const task = distill('interactive')
    await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS + 1)
    const result = await task

    expect(result.success).toBe(false)
    expect(result.timedOut).toBe(true)
  })

  it('forgoes the retry, so one stall cannot cost two budgets', async () => {
    sendMessage.mockReturnValue(new Promise(() => {}))

    const task = distill('interactive')
    await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS + 1)
    await task

    // The whole defect, in one number: a background pass here gets a second
    // attempt at a fresh socket, and the turn waits out both.
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('hands the provider the interactive budget rather than the background one', async () => {
    sendMessage.mockResolvedValue({
      content: '{"keywords":["mission"]}',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    })

    await distill('interactive')

    const [params] = sendMessage.mock.calls[0]
    expect(params.requestTimeoutMs).toBeLessThan(CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS)
  })

  it('leaves the proactive pass on the background tier when no tier is named', async () => {
    sendMessage.mockReturnValue(new Promise(() => {}))

    const task = distill()
    // Still healthy at the interactive ceiling — nobody is waiting on this one.
    await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_INTERACTIVE_MS + 1)
    expect(sendMessage).toHaveBeenCalledTimes(1)

    await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
    await jest.advanceTimersByTimeAsync(CHEAP_LLM_TASK_TIMEOUT_MS + 1)
    const result = await task

    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(result.success).toBe(false)
  })
})
