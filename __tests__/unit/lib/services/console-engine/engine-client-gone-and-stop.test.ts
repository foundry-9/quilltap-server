/**
 * A console turn runs to its end when its client goes away, and ends early only
 * when it is asked to: the operator's Stop (`?action=stop-turn`) aborts it on
 * the server.
 */

jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresApiKey: jest.fn().mockReturnValue(false),
  acceptsApiKey: jest.fn().mockReturnValue(false),
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(async () => ({ cheapLLMSettings: {} })),
  getChatParallelCallsSettings: jest.fn(async () => ({ maxParallelCalls: 1 })),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: jest.fn(),
}))
jest.mock('@/lib/chat/tool-executor', () => ({ detectToolCalls: jest.fn(), executeToolCallWithContext: jest.fn() }))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerContextSummaryCheck: jest.fn(async () => undefined),
  triggerTurnMemoryExtraction: jest.fn(async () => undefined),
}))
jest.mock('@/lib/services/console-engine/turn-attachments', () => ({
  loadConsoleTurnAttachments: jest.fn(async () => new Map()),
  composeAttachmentContent: jest.fn((content: string) => content),
}))

import { handleStopConversation } from '@/lib/api/stop-conversation'
import { detectToolCalls, executeToolCallWithContext } from '@/lib/chat/tool-executor'
import { currentTurnStopSignal } from '@/lib/chat/turn-control'
import { runConsoleTurn } from '@/lib/services/console-engine/engine'
import type { ConsolePersona } from '@/lib/services/console-engine/persona'
import { triggerContextSummaryCheck } from '@/lib/services/chat-message/memory-trigger.service'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'

const DEFAULT_PROFILE = { id: 'conn-1', provider: 'OPENAI', modelName: 'a-model', allowToolUse: true, apiKeyId: 'key-1' }

const persona = {
  chatType: 'brahma',
  label: 'Test Console',
  surface: 'test-console',
  defaultConnectionProfile: async () => DEFAULT_PROFILE as never,
  maxAgentTurns: async () => 5,
  planTurn: () => ({ effectCeiling: 'read', agentKind: 'research', stuckNudge: 'stop' }),
  buildTools: async () => ({ tools: [{ name: 'run_sql' }], modelSupportsNativeTools: true, useNativeWebSearch: false }) as never,
  textBlockToolOptions: () => ({}) as never,
  toolContext: () => ({}),
  buildSystemPrompt: async () => 'SYSTEM',
  salvageMessage: () => 'salvaged',
  finishAnswer: ({ text }: { text: string }) => ({ content: text }),
} as unknown as ConsolePersona

const tick = () => new Promise((resolve) => setImmediate(resolve))
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await tick()
  expect(condition()).toBe(true)
}

/** A gate the test opens. */
function gate() {
  let open!: () => void
  const passed = new Promise<void>((resolve) => { open = resolve })
  return { passed, open }
}

async function ask(PROFILE: unknown = DEFAULT_PROFILE) {
  const saved: Array<{ role: string; content: string }> = []
  const repos = {
    chats: {
      findById: async () => ({ id: 'chat-1', chatType: 'brahma', consoleConnectionProfileId: 'conn-1', participants: [] }),
      addMessage: async (_id: string, message: { role: string; content: string }) => { saved.push(message) },
      getMessages: async () => [],
    },
    connections: { findById: async () => PROFILE, findApiKeyById: async () => ({ id: 'key-1', key_value: 'made-up' }) },
  }
  const stream = await runConsoleTurn(persona, repos as never, 'chat-1', 'u1', { content: 'How many?' })
  return { rows: () => saved.map((m) => (m.role === 'TOOL' ? 'TOOL' : `${m.role}:${m.content}`)), stream }
}

/** The model asks for a tool once `first` opens, then answers. */
function toolThenAnswer(first: Promise<void> = Promise.resolve()): void {
  let call = 0
  jest.mocked(streamMessage).mockImplementation(async function* () {
    if (++call === 1) {
      await first
      yield { done: true, rawResponse: { n: 1 } }
      return
    }
    yield { content: 'Twelve.' }
    yield { done: true, rawResponse: { n: 2 } }
  } as never)
  jest.mocked(detectToolCalls).mockImplementation(((raw: { n: number }) =>
    raw?.n === 1 ? [{ name: 'run_sql', arguments: {}, callId: 'x' }] : []) as never)
}

beforeEach(() => jest.clearAllMocks())

describe('a reply whose provider never said why it stopped (#1107)', () => {
  const doneFrame = async (stream: ReadableStream<Uint8Array>) =>
    (await new Response(stream as never).text())
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
      .find((frame) => frame.kind === 'done')

  it.each([
    ['OPENROUTER', null, true],
    ['LLAMA_CPP', null, true],
    ['OPENROUTER', 'stop', undefined],
    ['OPENAI_COMPATIBLE', null, undefined],
  ])('%s ending with %s: the reply is saved, and the done frame says %s', async (provider, finish_reason, marked) => {
    jest.mocked(detectToolCalls).mockReturnValue([])
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: 'There are tw' }
      yield { done: true, rawResponse: { choices: [{ finish_reason }] } }
    } as never)
    const { rows, stream } = await ask({ ...DEFAULT_PROFILE, provider })
    const done = await doneFrame(stream)
    expect(rows()).toEqual(['USER:How many?', 'ASSISTANT:There are tw'])
    expect(done.endedWithoutReason).toBe(marked)
  })

  it('does not mark the notice that stands in for a blank reply', async () => {
    jest.mocked(detectToolCalls).mockReturnValue([])
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { done: true, rawResponse: { choices: [{ finish_reason: null }] } }
    } as never)
    const { rows, stream } = await ask({ ...DEFAULT_PROFILE, provider: 'OPENROUTER' })
    const done = await doneFrame(stream)
    expect(rows()).toEqual(['USER:How many?', 'ASSISTANT:salvaged'])
    expect(done.endedWithoutReason).toBeUndefined()
  })

  it('does not mark a reply the operator stopped', async () => {
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: 'There are tw' }
      const signal = currentTurnStopSignal()!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      yield { done: true, rawResponse: { choices: [{ finish_reason: null }] } }
    } as never)
    const { stream } = await ask({ ...DEFAULT_PROFILE, provider: 'OPENROUTER' })
    const done = doneFrame(stream)
    await until(() => jest.mocked(streamMessage).mock.calls.length === 1)
    await tick()
    await handleStopConversation('chat-1', 'test-console')
    expect(await done).toMatchObject({ outcome: 'finished' })
    expect((await done).endedWithoutReason).toBeUndefined()
  })
})

describe('the client goes away', () => {
  it.each(['before the tool call', 'while the tool runs'] as const)('%s: the run finishes and saves everything', async (moment) => {
    const first = gate(), tool = gate()
    toolThenAnswer(first.passed)
    jest.mocked(executeToolCallWithContext).mockImplementation((async () => {
      await tool.passed
      return { toolName: 'run_sql', success: true, result: { rows: [12] } }
    }) as never)
    const { rows, stream } = await ask()
    const reader = stream.getReader()
    if (moment === 'before the tool call') {
      await until(() => jest.mocked(streamMessage).mock.calls.length === 1)
    } else {
      first.open()
      await until(() => jest.mocked(executeToolCallWithContext).mock.calls.length === 1)
    }
    await reader.cancel()
    first.open()
    tool.open()
    await until(() => jest.mocked(triggerContextSummaryCheck).mock.calls.length === 1)
    expect(rows()).toEqual(['USER:How many?', 'ASSISTANT:', 'TOOL', 'ASSISTANT:Twelve.'])
  })
})

describe('Stop', () => {
  /** As the real `streamMessage` does under a turn-control handle: ends quietly at the stop. */
  function speakUntilStopped(said: string[]): void {
    jest.mocked(streamMessage).mockImplementation(async function* () {
      for (const content of said) yield { content }
      const signal = currentTurnStopSignal()!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    } as never)
  }

  it('aborts the run, keeps what streamed as the reply, and asks no model after it', async () => {
    speakUntilStopped(['There are ', 'tw'])
    const { rows, stream } = await ask()
    const text = new Response(stream as never).text()
    await until(() => jest.mocked(streamMessage).mock.calls.length === 1)
    await tick()
    const answer = await handleStopConversation('chat-1', 'test-console')
    expect(await answer.json()).toEqual({ stopped: 1, settled: true })
    expect(rows()).toEqual(['USER:How many?', 'ASSISTANT:There are tw'])
    expect(await text).toContain('"kind":"done"')
    expect(streamMessage).toHaveBeenCalledTimes(1)
    expect(triggerContextSummaryCheck).not.toHaveBeenCalled()
  })

  it('reaches a run whose client has already gone', async () => {
    speakUntilStopped(['Half'])
    const { rows, stream } = await ask()
    await until(() => jest.mocked(streamMessage).mock.calls.length === 1)
    await stream.cancel()
    await handleStopConversation('chat-1', 'test-console')
    expect(rows()).toEqual(['USER:How many?', 'ASSISTANT:Half'])
  })

  const LONG_PROSE = 'The mill stands where the two rivers meet. '.repeat(20).trim()
  // Nobody asks again after a Stop, so what arrived is all there is (L376).
  it.each([
    ['a final answer written as a text block, cut inside it', '[[submit_final_response response="There are tw', 'There are tw'],
    ['a final answer whose block had closed', 'Here. [[submit_final_response response="Twelve." /]]', 'Twelve.'],
    ['more prose than the answer it had begun to submit', `${LONG_PROSE} [[submit_final_response response="In sho`, `${LONG_PROSE}\n\nIn sho`],
    ['prose it had begun to submit again', `${LONG_PROSE} [[submit_final_response response="The mi`, LONG_PROSE],
    ['prose before another call', 'I look. [[search query="har', 'I look.'],
  ])('keeps what had arrived in Text-block mode: %s', async (_label, said, kept) => {
    speakUntilStopped([said])
    const { rows, stream } = await ask({ ...DEFAULT_PROFILE, pseudoToolMode: 'text-block' })
    const text = new Response(stream as never).text()
    await until(() => jest.mocked(streamMessage).mock.calls.length === 1)
    await tick()
    await handleStopConversation('chat-1', 'test-console')
    await text
    expect(rows()).toEqual(['USER:How many?', `ASSISTANT:${kept}`])
  })

  it('stores no reply and shows no error when nothing had streamed', async () => {
    speakUntilStopped([])
    const { rows, stream } = await ask()
    const text = new Response(stream as never).text()
    await until(() => jest.mocked(streamMessage).mock.calls.length === 1)
    await handleStopConversation('chat-1', 'test-console')
    expect(rows()).toEqual(['USER:How many?'])
    expect(await text).not.toContain('"kind":"error"')
  })

  it('pressed while a tool runs: its result is kept, and no further model call is made', async () => {
    const tool = gate()
    toolThenAnswer()
    jest.mocked(executeToolCallWithContext).mockImplementation((async () => {
      await tool.passed
      return { toolName: 'run_sql', success: true, result: { rows: [12] } }
    }) as never)
    const { rows, stream } = await ask()
    const text = new Response(stream as never).text()
    await until(() => jest.mocked(executeToolCallWithContext).mock.calls.length === 1)
    const stopping = handleStopConversation('chat-1', 'test-console')
    tool.open()
    await stopping
    await text
    expect(rows()).toEqual(['USER:How many?', 'ASSISTANT:', 'TOOL'])
    expect(streamMessage).toHaveBeenCalledTimes(1)
  })

  it('says when there was nothing to stop', async () => {
    expect(await (await handleStopConversation('chat-1', 'test-console')).json()).toEqual({ stopped: 0, settled: true })
  })
})
