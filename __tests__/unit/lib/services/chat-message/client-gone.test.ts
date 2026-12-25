/**
 * A client that goes away mid-reply (a page reload, a closed window, a dropped
 * connection) does not end the turn: it runs to its end on the server, and
 * everything is saved as if the client were still there.
 */

import { executeToolCallWithContext } from '@/lib/chat/tool-executor'
import { getRepositories } from '@/lib/repositories/factory'
import { finalizeScriptedOpener } from '@/lib/services/chat-message/message-finalizer.service'
import * as triggers from '@/lib/services/chat-message/memory-trigger.service'
import { runNativeToolLoop } from '@/lib/services/chat-message/native-tool-loop.service'
import { makePreservePartialOnError, runPrimaryStream } from '@/lib/services/chat-message/primary-stream.service'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import { executeTurnChain } from '@/lib/services/chat-message/turn-orchestrator.service'
import { openTurnStream } from '@/lib/services/chat-message/turn-stream'

import { readSourceFiles } from '../../../../helpers/source-tree'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: jest.fn(),
}))
jest.mock('@/lib/chat/tool-executor', () => ({
  detectToolCalls: jest.fn((raw: { calls?: unknown[] } | null) => raw?.calls ?? []),
  executeToolCallWithContext: jest.fn(),
}))

const seat = (id: string, controlledBy = 'llm') => ({
  id, type: 'CHARACTER', characterId: `c${id}`, controlledBy, status: 'active', isActive: true,
})

/** The operator (U) and two characters. Basil (B) speaks, then the operator has the floor. */
function world() {
  const saved: Array<{ role: string; content: string }> = []
  const characters = ['U', 'A', 'B'].map((id) => ({ id: `c${id}`, name: `Name ${id}`, talkativeness: 0.5 }))
  const chat = {
    id: 'chat-1',
    participants: [seat('U', 'user'), seat('A'), seat('B')],
    turnQueue: '[]',
    isPaused: false,
    spokenThisCycleParticipantIds: '["A"]',
    cycleOrderParticipantIds: '["U"]',
  }
  const repos = {
    chats: {
      findById: async () => ({ ...chat }),
      getMessages: async () => [],
      update: async (_id: string, update: object) => Object.assign(chat, update),
      addMessage: async (_id: string, message: { role: string; content: string }) => { saved.push(message) },
      updateMessage: jest.fn(),
    },
    characters: { findByIds: async () => characters, findById: async () => characters[2] },
    chatInforms: { markConsumed: jest.fn() },
    docMountLinkMeta: { addSubject: jest.fn() },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never)
  return { saved, chat, repos, characters }
}

const streamingState = (more: object = {}) => ({
  fullResponse: '',
  effectiveProfile: { id: 'p', name: 'p', provider: 'OPENAI', modelName: 'm' },
  effectiveApiKey: 'k',
  usage: null,
  routeFailures: [],
  routeVia: 'primary',
  hasStartedStreaming: false,
  ...more,
})

const PROFILE = { id: 'p', provider: 'OPENAI', modelName: 'm' }

/** Basil's whole turn: the reply streams, then is saved and closed. */
async function basilsTurn(w: ReturnType<typeof world>, controller: ReadableStreamDefaultController<Uint8Array>, encoder: TextEncoder) {
  const streaming = streamingState()
  const common = {
    repos: w.repos, chatId: 'chat-1', character: w.characters[2], characterParticipant: { id: 'B', status: 'active' },
    streaming, preGeneratedAssistantMessageId: '00000000-0000-4000-8000-000000000001',
  }
  await runPrimaryStream({
    ...common, userId: 'u', chat: w.chat, userParticipantId: 'U', isMultiCharacter: true, formattedMessages: [],
    modelParams: {}, actualTools: [], useNativeWebSearch: false, resolvedToolMode: 'none', attachedFiles: [],
    controller, encoder, preservePartialOnError: makePreservePartialOnError(common as never),
  } as never)
  return finalizeScriptedOpener({
    ...common, userId: 'u', chat: w.chat, userParticipantId: 'U', isMultiCharacter: true, content: streaming.fullResponse,
    connectionProfile: PROFILE, chatSettings: { cheapLLMSettings: {} }, participantCharacters: new Map(), controller, encoder,
  } as never)
}

/** The model says four words; the client leaves (`leave`) before the third. */
function fourWords(leave: () => Promise<void>): void {
  jest.mocked(streamMessage).mockImplementation(async function* () {
    let count = 0
    for (const content of ['One ', 'two ', 'three ', 'four.']) {
      if (++count === 3) await leave()
      yield { content }
    }
    yield { done: true, rawResponse: {} }
  } as never)
}

/** Open a turn stream; `leave()` drops its client, `ended` settles with the body. */
function served(body: (controller: ReadableStreamDefaultController<Uint8Array>, encoder: TextEncoder) => Promise<unknown>) {
  let ended!: Promise<unknown>
  const stream = openTurnStream('chat-1', async (controller, encoder) => {
    ended = body(controller, encoder)
    await ended
  })
  const reader = stream.getReader()
  return { leave: () => reader.cancel(), ended: () => ended }
}

beforeEach(() => jest.clearAllMocks())

it('saves the whole reply and queues the after-turn work when the client leaves mid-reply', async () => {
  const w = world()
  const client: { leave: () => Promise<void> } = { leave: async () => undefined }
  fourWords(() => client.leave())
  const turn = served((controller, encoder) => basilsTurn(w, controller, encoder))
  client.leave = turn.leave
  await turn.ended()

  expect(w.saved.map((m) => m.content)).toEqual(['One two three four.'])
  expect(triggers.triggerTurnMemoryExtraction).toHaveBeenCalledTimes(1)
  expect(triggers.triggerContextSummaryCheck).toHaveBeenCalledTimes(1)
  expect(triggers.triggerChatDangerClassification).toHaveBeenCalledTimes(1)
})

it('carries a chain on without its client, and does not pause the room', async () => {
  const w = world()
  const client: { leave: () => Promise<void> } = { leave: async () => undefined }
  fourWords(() => client.leave())
  let decisions = 0
  const turn = served((controller, encoder) => executeTurnChain({
    repos: w.repos, chatId: 'chat-1', userId: 'u', initialContinueMode: false, controller, encoder,
    initialResult: { isMultiCharacter: true, hasContent: true, messageId: 'm', userParticipantId: 'U', isPaused: false },
    decideNextTurn: async () => (++decisions === 1
      ? { chain: true, participantId: 'B', characterName: 'Name B', reason: 'continue' }
      : { chain: false, reason: 'cycle_complete' }),
    processChainedMessage: () => basilsTurn(w, controller, encoder),
  } as never))
  client.leave = turn.leave
  await turn.ended()

  expect(w.saved.map((m) => m.content)).toEqual(['One two three four.'])
  expect(w.chat.isPaused).toBe(false)
  expect(decisions).toBe(2)
})

it('keeps the tool’s result and the prose, and asks for the rest of the reply, when the client leaves while a tool runs', async () => {
  let leave: () => Promise<void> = async () => undefined
  jest.mocked(executeToolCallWithContext).mockImplementation((async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await leave()
    return { toolName: 'doc_write_file', success: true, result: { written: true } }
  }) as never)
  jest.mocked(streamMessage).mockImplementation(async function* () {
    yield { content: 'There, it is written.' }
    yield { done: true, rawResponse: {} }
  } as never)
  const preserve = jest.fn(async () => undefined)
  const toolMessages: Array<{ toolName: string }> = []
  const streaming = streamingState({ fullResponse: 'Ada takes up her pen. ', rawResponse: { calls: [{ name: 'doc_write_file', arguments: {}, callId: 'x' }] } })
  const turn = served((controller, encoder) => runNativeToolLoop({
    repos: {}, chatId: 'chat-1', userId: 'u', character: { id: 'a', name: 'Ada' }, characterParticipant: { id: 'p' },
    preGeneratedAssistantMessageId: 'm', agentMode: { enabled: false }, formattedMessages: [], modelParams: {},
    actualTools: [], useNativeWebSearch: false, toolContext: {}, streaming, toolMessages, generatedImagePaths: [],
    controller, encoder, preservePartialOnError: preserve,
  } as never))
  leave = turn.leave
  await turn.ended()

  expect(toolMessages.map((m) => m.toolName)).toEqual(['doc_write_file'])
  expect(streaming.fullResponse).toBe('Ada takes up her pen. There, it is written.')
  expect(preserve).not.toHaveBeenCalled()
})

it('writes every frame of a turn through safeEnqueue, the one place that calls enqueue', () => {
  const bare = readSourceFiles({ roots: ['lib/services/chat-message'] })
    .flatMap(({ rel, text }) => (text.match(/controller\.enqueue\(/g) ?? []).map(() => rel))
  expect(bare).toEqual(['lib/services/chat-message/streaming.service.ts'])
})
