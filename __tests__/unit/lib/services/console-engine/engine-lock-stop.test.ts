/**
 * A console turn the lock stops keeps what had streamed as its reply, runs no
 * further tool and starts no background work.
 */

jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresApiKey: jest.fn().mockReturnValue(false),
  acceptsApiKey: jest.fn().mockReturnValue(false),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerContextSummaryCheck: jest.fn(async () => undefined),
  triggerTurnMemoryExtraction: jest.fn(async () => undefined),
}))
jest.mock('@/lib/services/console-engine/turn-attachments', () => ({
  loadConsoleTurnAttachments: jest.fn(async () => new Map()),
  composeAttachmentContent: jest.fn((content: string) => content),
}))

import { allowRunsAfterUnlock, currentRunStopSignal, RunStoppedError, stopRunsForLock } from '@/lib/process/stoppable-runs'
import { runConsoleTurn } from '@/lib/services/console-engine/engine'
import type { ConsolePersona } from '@/lib/services/console-engine/persona'
import { triggerContextSummaryCheck } from '@/lib/services/chat-message/memory-trigger.service'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'

const PROFILE = { id: 'conn-1', provider: 'OLLAMA', modelName: 'local-model', allowToolUse: true, apiKeyId: 'key-1' }

const persona = {
  chatType: 'brahma',
  label: 'Test Console',
  surface: 'test-console',
  defaultConnectionProfile: async () => PROFILE as never,
  maxAgentTurns: async () => 3,
  planTurn: () => ({ effectCeiling: 'read', agentKind: 'research', stuckNudge: 'stop' }),
  buildTools: async () => ({ tools: [], modelSupportsNativeTools: false, useNativeWebSearch: false }) as never,
  textBlockToolOptions: () => ({}) as never,
  toolContext: () => ({}),
  buildSystemPrompt: async () => 'SYSTEM',
  salvageMessage: () => 'salvaged',
  finishAnswer: ({ text }: { text: string }) => ({ content: text }),
} as unknown as ConsolePersona

/** What the real `streamMessage` does at a lock, after saying `said`. */
function streamThatIsStopped(said: string[]): void {
  jest.mocked(streamMessage).mockImplementation(async function* () {
    for (const content of said) yield { content }
    const signal = currentRunStopSignal()!
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    throw new RunStoppedError()
  } as never)
}

async function lockMidReply() {
  const saved: Array<{ role: string; content: string }> = []
  const repos = {
    chats: {
      findById: async () => ({ id: 'chat-1', chatType: 'brahma', consoleConnectionProfileId: 'conn-1', participants: [] }),
      addMessage: async (_id: string, message: { role: string; content: string }) => { saved.push(message) },
      getMessages: async () => saved,
    },
    connections: { findById: async () => PROFILE, findApiKeyById: async () => ({ id: 'key-1', key_value: 'made-up' }) },
  }
  const stream = await runConsoleTurn(persona, repos as never, 'chat-1', 'u1', { content: 'ask' })
  const read = new Response(stream as never).text()
  // Stop waiting should the turn fail before it ever asks the model.
  let ended = false
  void read.then(() => { ended = true })
  while (!ended && jest.mocked(streamMessage).mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  await stopRunsForLock()
  const text = await read
  return { saved, text }
}

beforeEach(() => jest.clearAllMocks())
afterEach(() => allowRunsAfterUnlock())

it('keeps what streamed, and ends with the ordinary done frame', async () => {
  streamThatIsStopped(['The lamp ', 'went'])
  const { saved, text } = await lockMidReply()
  expect(saved.map((m) => [m.role, m.content])).toEqual([['USER', 'ask'], ['ASSISTANT', 'The lamp went']])
  expect(text).toContain('"kind":"done"')
  expect(text).not.toContain('"kind":"error"')
  expect(streamMessage).toHaveBeenCalledTimes(1)
  expect(triggerContextSummaryCheck).not.toHaveBeenCalled()
})

it('stores no reply when nothing had streamed, and says why it ended', async () => {
  streamThatIsStopped([])
  const { saved, text } = await lockMidReply()
  expect(saved.map((m) => m.role)).toEqual(['USER'])
  expect(text).toContain('Quilltap was locked')
})
