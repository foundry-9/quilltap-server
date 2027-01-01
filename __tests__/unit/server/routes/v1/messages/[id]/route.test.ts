/**
 * Regression tests for the per-message edit/delete endpoints (commit b996d2eb).
 *
 * The old path located a message by loading and Zod-validating every message in
 * every chat, then SAVED by clearing the whole chat and re-inserting the
 * survivors one at a time — which silently dropped any sibling message that
 * failed validation (latent data loss) and was O(n²). The fix resolves the
 * owning chat with a single indexed lookup (findChatIdForMessage) and mutates
 * only the targeted row via updateMessage / deleteMessagesByIds.
 *
 * These tests pin: (1) edits/deletes NEVER call addMessage, only
 * the targeted single-row ops; (2) an unknown message id 404s without loading any chat.
 */

// Use global `jest` so module mocks hoist before the route import.

let mockCtx: any

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))

jest.mock('@/lib/api/middleware', () => {
  // The fake requests carry no URL, so the action comes from this mock, which a
  // test points at 'swipe' or 'reattribute'; dispatch then follows the real
  // rule (no action → fallback or 400, unknown → 400).
  const getActionParam = jest.fn(() => null as string | null)
  return {
    createContextParamsHandler: (handler: (req: any, ctx: any, params: any) => Promise<any>) => {
      return async (req: any, routeCtx: any) => handler(req, mockCtx, await routeCtx.params)
    },
    getActionParam,
    dispatchAction: (
      _req: unknown,
      _spec: unknown,
      handlers: Record<string, () => Promise<unknown>>,
      fallback?: () => Promise<unknown>,
    ) => {
      const action = getActionParam()
      if (action === null) {
        return fallback ? fallback() : { __kind: 'badRequest', status: 400, msg: 'Action parameter required' }
      }
      const handler = handlers[action]
      return handler ? handler() : { __kind: 'badRequest', status: 400, msg: `Unknown action: ${action}` }
    },
  }
})

jest.mock('@/lib/api/responses', () => ({
  notFound: (what: string) => ({ __kind: 'notFound', status: 404, what }),
  badRequest: (msg: string) => ({ __kind: 'badRequest', status: 400, msg }),
  serverError: (msg: string) => ({ __kind: 'serverError', status: 500, msg }),
  // Stand-ins for the response helpers: the payload lands on `.body`.
  successResponse: (data: any, status = 200) => ({ body: data, status }),
  created: (data: any) => ({ body: data, status: 201 }),
  validationError: (error: any) => ({ __kind: 'validationError', status: 400, issues: error.issues }),
}))

jest.mock('@/lib/services/chat-message/regenerate-swipe.service', () => ({
  regenerateMessageAsSwipe: jest.fn(),
  SwipeStoppedError: class extends Error {},
}))
// The SSE encoders are one-line `encodeFrame` calls in the real module; the
// fakes make the same calls so a test can read the stream back as frames.
jest.mock('@/lib/services/chat-message/streaming.service', () => {
  const { encodeFrame } = jest.requireActual('@/lib/chat/stream-frames')
  return {
  encodeContentChunk: (enc: TextEncoder, text: string) => encodeFrame(enc, { kind: 'content', text }),
  encodeReasoningChunk: (enc: TextEncoder, text: string) => encodeFrame(enc, { kind: 'reasoning', text }),
  encodeStatusEvent: (enc: TextEncoder, status: any) => encodeFrame(enc, { kind: 'status', status }),
  encodeErrorEvent: (enc: TextEncoder, message: string, errorType: string, details: string) =>
    encodeFrame(enc, { kind: 'error', message, errorType, details }),
  safeEnqueue: (controller: any, data: any) => { controller.enqueue(data); return true },
  safeClose: (controller: any) => { controller.close() },
  }
})
jest.mock('@/lib/services/chat-message/request-helpers', () => ({
  sseStreamResponse: (stream: any) => ({ __kind: 'sse', stream }),
}))
// The real stream helper runs over the fakes above.
jest.mock('@/lib/services/chat-message', () => ({
  runSwipeRegeneration: jest.requireActual('@/lib/services/chat-message/regenerate-swipe-stream').runSwipeRegeneration,
  streamSwipeRegeneration: jest.requireActual('@/lib/services/chat-message/regenerate-swipe-stream').streamSwipeRegeneration,
}))

jest.mock('@/lib/memory/retire', () => ({
  retireMemories: jest.fn().mockResolvedValue({ retired: 1 }),
}))
jest.mock('@/lib/chat/context-summary', () => ({
  invalidateContextSummaryIfMessageCovered: jest.fn().mockResolvedValue(undefined),
}))
// The real trigger runs over a fake queue, so a queue failure is swallowed by it.
jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueConversationRender: jest.fn().mockResolvedValue({ jobId: 'job-1', isNew: true }),
  enqueueMemoryExtraction: jest.fn(),
  runningTurnExtraction: jest.fn(),
}))
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }))
jest.mock('@/lib/memory/extraction', () => ({ resolveChatExtractionProfileId: jest.fn() }))
jest.mock('@/lib/memory/settings', () => ({ readExtractionSettings: jest.fn().mockResolvedValue({}) }))

import { PUT, DELETE, POST } from '@/server/routes/v1/messages/[id]/route'
import { regenerateMessageAsSwipe } from '@/lib/services/chat-message/regenerate-swipe.service'
import { getActionParam } from '@/lib/api/middleware'
import { retireMemories } from '@/lib/memory/retire'
import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary'
import { enqueueConversationRender, enqueueMemoryExtraction, runningTurnExtraction } from '@/lib/background-jobs/queue-service'
import { resolveChatExtractionProfileId } from '@/lib/memory/extraction'
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/origin-keywords'
import { sqliteError } from '@/__tests__/helpers/sqlite-fault'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'

const MESSAGE_ID = 'msg-1'
const CHAT_ID = 'chat-1'
const OWNER_ID = 'user-1'

function buildMessage(overrides: Record<string, any> = {}) {
  return { type: 'message', role: 'ASSISTANT', id: MESSAGE_ID, content: 'original', participantId: 'p1', ...overrides }
}

/** A memory as `findBySourceMessageIds` answers it. */
const stored = (id: string, sourceMessageId: string, extra = {}) => ({
  id, sourceMessageId, characterId: 'c1', kind: 'semantic', source: 'AUTO', tier: 'hot', sceneCloseId: null, keystone: false, keywords: [], ...extra,
})

/** The typed, loud stand-in, as the route gets it and as the modules under it do. */
let fake: FakeRepositories
function buildRepos(overrides: Record<string, any> = {}): any {
  fake = useFakeRepositories({
    chats: {
      findChatIdForMessage: jest.fn().mockResolvedValue(CHAT_ID),
      findById: jest.fn().mockResolvedValue({ id: CHAT_ID }),
      getMessages: jest.fn().mockResolvedValue([buildMessage()]),
      updateMessage: jest.fn().mockResolvedValue(buildMessage({ content: 'edited' })),
      deleteMessagesByIds: jest.fn(async (_chatId: string, ids: string[]) => ids.length),
      update: jest.fn().mockResolvedValue(undefined),
      addMessage: jest.fn().mockResolvedValue(undefined),
      ...overrides.chats,
    },
    memories: {
      findBySourceMessageIds: jest.fn().mockResolvedValue([]),
      ...overrides.memories,
    },
  })
  return fake.mocks
}

function putReq(content: string) {
  return { json: async () => ({ content }) } as never
}

function deleteReq(query = '') {
  return { url: `http://localhost/api/test?${new URLSearchParams(query)}` } as never
}

const params = { params: Promise.resolve({ id: MESSAGE_ID }) }

beforeEach(() => {
  jest.clearAllMocks()
})

describe('PUT /api/v1/messages/[id] — edit', () => {
  it('updates only the targeted row and never clears/rewrites the chat', async () => {
    const repos = buildRepos()
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await PUT(putReq('edited'), params)

    expect(repos.chats.updateMessage).toHaveBeenCalledWith(CHAT_ID, MESSAGE_ID, { content: 'edited' })
    expect(repos.chats.addMessage).not.toHaveBeenCalled()
    // Response carries the updated message so the Salon bubble reflects the edit.
    expect(res.body?.message?.content ?? res?.message?.content).toBe('edited')
  })

  it('resolves the chat with a single indexed lookup, not an account-wide scan', async () => {
    const repos = buildRepos()
    mockCtx = { user: { id: OWNER_ID }, repos }

    await PUT(putReq('edited'), params)

    expect(repos.chats.findChatIdForMessage).toHaveBeenCalledWith(MESSAGE_ID)
    expect(repos.chats.findById).toHaveBeenCalledWith(CHAT_ID)
  })

  it('404s when the message id resolves to no chat, without loading any chat', async () => {
    const repos = buildRepos({ chats: { findChatIdForMessage: jest.fn().mockResolvedValue(null) } })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await PUT(putReq('edited'), params)

    expect(res.__kind).toBe('notFound')
    expect(repos.chats.getMessages).not.toHaveBeenCalled()
    expect(repos.chats.updateMessage).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/v1/messages/[id]', () => {
  it('deletes only the targeted id and never clears/rewrites the chat', async () => {
    const repos = buildRepos()
    mockCtx = { user: { id: OWNER_ID }, repos }

    await DELETE(deleteReq(), params)

    expect(repos.chats.deleteMessagesByIds).toHaveBeenCalledWith(CHAT_ID, [MESSAGE_ID])
    expect(repos.chats.addMessage).not.toHaveBeenCalled()
  })

  it('deletes the whole swipe group by id when the target has a swipeGroupId', async () => {
    const messages = [
      buildMessage({ id: 'a', swipeGroupId: 'g1' }),
      buildMessage({ id: MESSAGE_ID, swipeGroupId: 'g1' }),
      buildMessage({ id: 'c', swipeGroupId: 'g2' }),
    ]
    const repos = buildRepos({ chats: { getMessages: jest.fn().mockResolvedValue(messages) } })
    mockCtx = { user: { id: OWNER_ID }, repos }

    await DELETE(deleteReq(), params)

    const [, ids] = repos.chats.deleteMessagesByIds.mock.calls[0]
    expect(new Set(ids)).toEqual(new Set(['a', MESSAGE_ID]))
  })
})

/** Refactor 5.1, S7.P1. The same on a real database: `message-delete-memories.integration.test.ts`. */
describe('DELETE /api/v1/messages/[id] and the memories of the turn', () => {
  const enqueueReread = enqueueMemoryExtraction as jest.Mock
  const retire = retireMemories as jest.Mock
  const line = (id: string, role: 'USER' | 'ASSISTANT', participantId: string, extra = {}) => buildMessage({ id, role, participantId, ...extra })
  /** A turn two characters answered (the line in hand is the first answer), and the turn after it. */
  const TURN = [line('u1', 'USER', 'p0'), line(MESSAGE_ID, 'ASSISTANT', 'p1'), line('a2', 'ASSISTANT', 'p2'), line('u2', 'USER', 'p0')]

  /** `p0` is a character the user plays. */
  const SEATS = ['p0', 'p1', 'p2'].map((id) => ({ id, type: 'CHARACTER', characterId: `c-${id}`, controlledBy: id === 'p0' ? 'user' : 'llm' }))

  /** A chat holding `messages`; the delete takes the rows, so a read after it finds what is left. */
  function prime(memories: ReturnType<typeof stored>[], messages = TURN) {
    let rows: any[] = messages
    const of = (ids: string[]) => memories.filter((m) => ids.includes(m.sourceMessageId))
    const repos = buildRepos({
      chats: {
        findById: jest.fn().mockResolvedValue({ id: CHAT_ID, participants: SEATS }),
        getMessages: jest.fn(async () => rows),
        readEveryEvent: jest.fn(async () => ({ rows, skipped: [] })),
        deleteMessagesByIds: jest.fn(async (_chatId: string, ids: string[]) => {
          const before = rows.length
          rows = rows.filter((m) => !ids.includes(m.id))
          return before - rows.length
        }),
      },
      memories: {
        findBySourceMessageIds: jest.fn(async (ids: string[]) => of(ids)),
      },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }
    return repos
  }
  const remove = (query = ''): Promise<any> => DELETE(deleteReq(query), params) as Promise<any>

  beforeEach(() => {
    retire.mockImplementation(async (ids: string[]) => ({ retired: ids.length }))
    enqueueReread.mockResolvedValue('reread-1')
    ;(runningTurnExtraction as jest.Mock).mockResolvedValue(null)
    ;(resolveChatExtractionProfileId as jest.Mock).mockResolvedValue('profile-1')
  })

  it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('a delete that fails is an error and retires nothing under %s (L122)', async (action) => {
    const repos = prime([stored('m1', MESSAGE_ID)])
    repos.chats.deleteMessagesByIds.mockRejectedValue(sqliteError('SQLITE_BUSY'))

    expect((await remove(`memoryAction=${action}`)).status).toBe(500)
    expect(retire).not.toHaveBeenCalled()
    expect(enqueueReread).not.toHaveBeenCalled()
  })

  it('a line somebody else deleted meanwhile is a 404, and its memories stay (L122)', async () => {
    const repos = prime([stored('m1', MESSAGE_ID)])
    repos.chats.deleteMessagesByIds.mockResolvedValue(0)

    expect((await remove('memoryAction=DELETE_MEMORIES')).status).toBe(404)
    expect(retire).not.toHaveBeenCalled()
  })

  it('the first line of a turn of two characters asks about the turn\'s memories (L130)', async () => {
    const repos = prime([stored('m1', 'a2'), stored('m2', 'a2'), stored('next', 'u2')])

    expect((await remove()).body).toMatchObject({ requiresConfirmation: true, memoryCount: 2, messageIds: [MESSAGE_ID] })
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
  })

  it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('a saved %s asks when memories of another line would go, and acts once the person was asked', async (action) => {
    const repos = prime([stored('m1', MESSAGE_ID), stored('m2', 'a2')])

    expect((await remove(`memoryAction=${action}`)).body)
      .toMatchObject({ requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 1, savedAction: action })
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
    expect(repos.memories.findBySourceMessageIds).toHaveBeenCalledTimes(1)
    expect(retire).not.toHaveBeenCalled()
    expect(enqueueReread).not.toHaveBeenCalled()

    expect((await remove(`memoryAction=${action}&skipConfirmation=true`)).body).toMatchObject({ success: true, memoriesDeleted: 2 })
  })

  it('a keystone, a scene memory and an episode stamped with the line are kept and not counted (L136)', async () => {
    const rows = [
      stored('turn', MESSAGE_ID),
      stored('keystone', MESSAGE_ID, { keystone: true }),
      stored('scene', MESSAGE_ID, { kind: 'episodic', sceneCloseId: 'close-1' }),
      stored('episode', MESSAGE_ID, { kind: 'episodic', keywords: [AUTOMATIC_EPISODE_KEYWORD] }),
    ]
    prime(rows)
    expect((await remove()).body).toMatchObject({ requiresConfirmation: true, memoryCount: 1 })

    await remove('memoryAction=DELETE_MEMORIES')
    expect(retire).toHaveBeenCalledWith(['turn'], { reason: 'message-cascade' })
  })

  it('REGENERATE_MEMORIES retires the turn\'s memories and queues one reread of it (L139)', async () => {
    prime([stored('m1', 'a2')])

    const res = await remove('memoryAction=REGENERATE_MEMORIES&skipConfirmation=true')

    expect(retire).toHaveBeenCalledWith(['m1'], { reason: 'message-cascade' })
    expect(enqueueReread).toHaveBeenCalledTimes(1)
    expect(enqueueReread).toHaveBeenCalledWith(expect.objectContaining({
      chatId: CHAT_ID, turnOpenerMessageId: 'u1', connectionProfileId: 'profile-1', backfill: true,
    }))
    expect(res.body).toMatchObject({ success: true, memoriesDeleted: 1 })
  })

  it('a deletion that leaves the memories behind says so, and is still a deletion', async () => {
    prime([stored('m1', MESSAGE_ID)])
    retire.mockRejectedValue(sqliteError('SQLITE_IOERR'))

    const res = await remove('memoryAction=DELETE_MEMORIES')

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ success: true, memoriesDeleted: 0, memoryDeleteFailed: true, memoryRegenerateFailed: false })
    expect(enqueueConversationRender).toHaveBeenCalledTimes(1)
  })

  it('with no profile to read with, the old memories stay and the answer says so', async () => {
    ;(resolveChatExtractionProfileId as jest.Mock).mockResolvedValue(null)
    prime([stored('m1', MESSAGE_ID)])

    const res = await remove('memoryAction=REGENERATE_MEMORIES')

    expect(res.body).toMatchObject({ success: true, memoriesDeleted: 0, memoryJobId: null, memoryRegenerateFailed: true })
    expect(retire).not.toHaveBeenCalled()
  })

  it('says how many went when the reread could not be queued after them', async () => {
    prime([stored('m1', MESSAGE_ID)])
    enqueueReread.mockRejectedValue(new Error('the queue is shut'))
    expect((await remove('memoryAction=REGENERATE_MEMORIES')).body)
      .toMatchObject({ success: true, memoriesDeleted: 1, memoryJobId: null, memoryRegenerateFailed: true })
  })

  it('with no line of the turn left there is nothing to read: the memories go, and it is no failure', async () => {
    ;(resolveChatExtractionProfileId as jest.Mock).mockResolvedValue(null)
    prime([stored('m1', MESSAGE_ID)], [line(MESSAGE_ID, 'ASSISTANT', 'p1'), line('u2', 'USER', 'p0')])

    const res = await remove('memoryAction=REGENERATE_MEMORIES')

    expect(retire).toHaveBeenCalledWith(['m1'], { reason: 'message-cascade' })
    expect(enqueueReread).not.toHaveBeenCalled()
    expect(res.body).toMatchObject({ memoriesDeleted: 1, memoryRegenerateFailed: false })
  })

  it('a turn of which only the line of a character the user plays is left is read again from it', async () => {
    prime([stored('m1', MESSAGE_ID)], [line('u1', 'USER', 'p0'), line(MESSAGE_ID, 'ASSISTANT', 'p1')])
    await remove('memoryAction=REGENERATE_MEMORIES')
    expect(enqueueReread).toHaveBeenCalledWith(expect.objectContaining({
      turnOpenerMessageId: 'u1', reread: { messageIds: ['u1', MESSAGE_ID], reason: 'message-cascade' },
    }))
  })

  it('a deleted opener leaves its lines to the turn before: they alone are read, and what that turn formed stays', async () => {
    prime([stored('before', 'a0'), stored('m1', 'a1')], [
      line('u0', 'USER', 'p0'), line('a0', 'ASSISTANT', 'p1'), line(MESSAGE_ID, 'USER', 'p0'), line('a1', 'ASSISTANT', 'p1'),
    ])
    await remove('memoryAction=REGENERATE_MEMORIES&skipConfirmation=true')
    expect(retire.mock.calls).toEqual([[['m1'], { reason: 'message-cascade' }]])
    expect(enqueueReread).toHaveBeenCalledTimes(1)
    expect(enqueueReread).toHaveBeenCalledWith(expect.objectContaining({
      turnOpenerMessageId: 'u0', reread: { messageIds: ['a1', MESSAGE_ID], reason: 'message-cascade', fromLinesOn: true },
    }))
  })

  it('a turn with no memories is not read again: nothing was there to replace', async () => {
    prime([])
    expect((await remove('memoryAction=REGENERATE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 0, memoryRegenerateFailed: false })
    expect(enqueueReread).not.toHaveBeenCalled()
  })

  it('a turn with no memories yet is read again when a job of it is running, which may have read the line', async () => {
    prime([])
    ;(runningTurnExtraction as jest.Mock).mockResolvedValue({ jobId: 'job-9', payload: {}, turnOpenerMessageId: 'u1' })
    expect((await remove('memoryAction=REGENERATE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 0, memoryJobId: 'reread-1' })
    expect(retire).not.toHaveBeenCalled()
  })

  it('a retire that fails under REGENERATE_MEMORIES says both halves', async () => {
    prime([stored('m1', MESSAGE_ID)])
    retire.mockRejectedValue(sqliteError('SQLITE_IOERR'))
    expect((await remove('memoryAction=REGENERATE_MEMORIES')).body)
      .toMatchObject({ success: true, memoriesDeleted: 0, memoryDeleteFailed: true, memoryRegenerateFailed: true })
    expect(enqueueReread).not.toHaveBeenCalled()
  })

  it('a deleted room line leaves no turn of its own, and the next speaker\'s is not touched', async () => {
    const repos = prime([stored('m1', MESSAGE_ID), stored('next', 'a2')], [
      line('a0', 'ASSISTANT', 'p2'), line(MESSAGE_ID, 'ASSISTANT', 'p1'), line('a2', 'ASSISTANT', 'p2'),
    ])
    repos.chats.findById.mockResolvedValue({ id: CHAT_ID, participants: SEATS, chatType: 'autonomous' })
    await remove('memoryAction=REGENERATE_MEMORIES')
    expect(retire).toHaveBeenCalledWith(['m1'], { reason: 'message-cascade' })
    expect(enqueueReread).not.toHaveBeenCalled()
  })

  it('keeps a row that cannot be told from one that must stay', async () => {
    prime([
      stored('turn', MESSAGE_ID), stored('odd-source', MESSAGE_ID, { source: '??' }), stored('odd-kind', MESSAGE_ID, { kind: '??' }),
      stored('odd-tier', MESSAGE_ID, { tier: '??' }), stored('odd-keywords', MESSAGE_ID, { keywords: null }),
    ])
    await remove('memoryAction=DELETE_MEMORIES')
    expect(retire).toHaveBeenCalledWith(['turn'], { reason: 'message-cascade' })
  })

  it.each(['chats', 'memories'] as const)('when the %s cannot be read it is an error, and nothing is deleted', async (key) => {
    const repos = prime([stored('m1', MESSAGE_ID)])
    if (key === 'chats') fake.failReads('chats', 'findChatIdForMessage')
    else fake.failReads('memories', 'findBySourceMessageIds')
    expect((await remove()).status).toBe(500)
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
  })

  it('reads the memories once, however many lines the turn has', async () => {
    const repos = prime([stored('m1', 'a2')], [line('u1', 'USER', 'p0'), ...Array.from({ length: 40 }, (_, i) => line(`b${i}`, 'ASSISTANT', 'p2')), line(MESSAGE_ID, 'ASSISTANT', 'p1'), line('a2', 'ASSISTANT', 'p2')])
    await remove()
    expect(repos.memories.findBySourceMessageIds).toHaveBeenCalledTimes(1)
  })
})

// jsdom has no WHATWG streams; the SSE handler builds a real ReadableStream.
// Borrow Node's, rather than moving the whole file to the node environment and
// disturbing the edit/delete tests above.
if (typeof (globalThis as any).ReadableStream === 'undefined') {
  ;(globalThis as any).ReadableStream = require('node:stream/web').ReadableStream
}

/**
 * Streaming regeneration. The Salon dims the line being replaced and fills it
 * back in as the new one arrives, which only works if the server narrates the
 * re-roll instead of going quiet until it is finished.
 */
describe('POST /api/v1/messages/[id]?action=swipe&stream=1', () => {
  function swipeReq(stream: boolean) {
    return {
      json: async () => ({}),
      text: async () => '',
      url: `http://localhost/api/test?${new URLSearchParams(stream ? 'stream=1' : '')}`,
    } as never
  }

  async function readStream(stream: ReadableStream<Uint8Array>): Promise<any[]> {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let text = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    return text
      .split('\n')
      .filter(line => line.startsWith('data: '))
      .map(line => JSON.parse(line.slice(6)))
  }

  beforeEach(() => {
    ;(getActionParam as jest.Mock).mockReturnValue('swipe')
  })

  it('forwards every progress event and ends with the persisted swipe', async () => {
    const repos = buildRepos({
      chats: { getMessages: jest.fn().mockResolvedValue([buildMessage({ role: 'ASSISTANT' })]) },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const newSwipe = { type: 'message', id: 'swipe-1', content: 'the new line' }
    ;(regenerateMessageAsSwipe as jest.Mock).mockImplementation(async ({ onProgress }: any) => {
      onProgress({ kind: 'status', stage: 'gathering', message: 'Regenerating — gathering...' })
      onProgress({ kind: 'delta', content: 'the new ' })
      onProgress({ kind: 'delta', content: 'line' })
      onProgress({ kind: 'reasoning', reasoning: 'thinking about it' })
      return newSwipe
    })

    const res: any = await POST(swipeReq(true), params)
    expect(res.__kind).toBe('sse')

    const events = await readStream(res.stream)
    expect(events[0].status.stage).toBe('gathering')
    expect(events.filter(e => e.kind === 'content').map(e => e.text)).toEqual(['the new ', 'line'])
    expect(events.find(e => e.kind === 'reasoning')?.text).toBe('thinking about it')
    expect(events.at(-1)).toEqual({ kind: 'swipeDone', message: newSwipe })
  })

  it.each([[null, true], ['stop', undefined]])('marks a new version whose provider gave the finish reason %s (#1091)', async (finish_reason, marked) => {
    const repos = buildRepos({
      chats: { getMessages: jest.fn().mockResolvedValue([buildMessage({ role: 'ASSISTANT' })]) },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }
    ;(regenerateMessageAsSwipe as jest.Mock).mockResolvedValue({
      type: 'message', id: 'swipe-1', content: 'the new', provider: 'OPENROUTER', rawResponse: { choices: [{ finish_reason }] },
    })

    const res: any = await POST(swipeReq(true), params)
    expect((await readStream(res.stream)).at(-1).endedWithoutReason).toBe(marked)
  })

  it('reports a mid-stream failure as an error event, not a dropped connection', async () => {
    const repos = buildRepos({
      chats: { getMessages: jest.fn().mockResolvedValue([buildMessage({ role: 'ASSISTANT' })]) },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }
    ;(regenerateMessageAsSwipe as jest.Mock).mockRejectedValue(new Error('provider went quiet'))

    const res: any = await POST(swipeReq(true), params)
    const events = await readStream(res.stream)

    expect(events.at(-1).kind).toBe('error')
    expect(events.at(-1).message).toBe('Failed to generate alternative response')
    expect(events.at(-1).details).toBe('provider went quiet')
  })

  it('refuses a staff message before the stream opens, as an ordinary JSON error', async () => {
    const repos = buildRepos({
      chats: {
        getMessages: jest.fn().mockResolvedValue([buildMessage({ role: 'ASSISTANT', systemSender: 'host' })]),
      },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await POST(swipeReq(true), params)

    expect(res.__kind).toBe('badRequest')
    expect(regenerateMessageAsSwipe).not.toHaveBeenCalled()
  })

  it('still answers with JSON when the caller does not ask for a stream', async () => {
    const repos = buildRepos({
      chats: { getMessages: jest.fn().mockResolvedValue([buildMessage({ role: 'ASSISTANT' })]) },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }
    ;(regenerateMessageAsSwipe as jest.Mock).mockResolvedValue({ id: 'swipe-1' })

    const res: any = await POST(swipeReq(false), params)

    expect(res.status).toBe(201)
    expect(res.body.message).toEqual({ id: 'swipe-1' })
  })
})

/** #918: a summary that covers the line goes on crediting the old speaker. */
describe('POST /api/v1/messages/[id]?action=reattribute', () => {
  const TARGET = '33333333-3333-4333-8333-333333333333'
  const invalidate = invalidateContextSummaryIfMessageCovered as jest.Mock

  function prime(participants: Array<{ id: string }>, chats: Record<string, any> = {}) {
    ;(getActionParam as jest.Mock).mockReturnValue('reattribute')
    const repos: any = buildRepos({
      chats: { findById: jest.fn().mockResolvedValue({ id: CHAT_ID, participants }), ...chats },
      memories: { findBySourceMessageId: jest.fn().mockResolvedValue([]) },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }
    return repos
  }
  const reattribute = (): Promise<any> => POST(
    { json: async () => ({ newParticipantId: TARGET }), url: 'http://localhost/api/test' } as never,
    params,
  ) as Promise<any>

  it('checks the running summary for the moved line, after the row is written', async () => {
    const repos = prime([{ id: 'p1' }, { id: TARGET }])

    const res = await reattribute()

    expect(res.status).toBe(200)
    expect(repos.chats.updateMessage).toHaveBeenCalledWith(CHAT_ID, MESSAGE_ID, { participantId: TARGET })
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith(CHAT_ID, [MESSAGE_ID])
    expect(invalidate.mock.invocationCallOrder[0])
      .toBeGreaterThan(repos.chats.updateMessage.mock.invocationCallOrder[0])
  })

  it('leaves the summary alone when nothing moved', async () => {
    prime([{ id: 'p1' }])
    expect((await reattribute()).status).toBe(400)

    prime([{ id: 'p1' }, { id: TARGET }], { updateMessage: jest.fn().mockResolvedValue(null) })
    expect((await reattribute()).status).toBe(404)

    expect(invalidate).not.toHaveBeenCalled()
  })

  /** #1016: this lost the memories and the summary of a line that never moved. */
  it('refuses the speaker the line already has, and touches nothing', async () => {
    const repos = prime([{ id: 'p1' }, { id: TARGET }], {
      getMessages: jest.fn().mockResolvedValue([buildMessage({ participantId: TARGET })]),
    })
    repos.memories.findBySourceMessageId.mockResolvedValue([{ id: 'mem-1', keywords: [] }])

    expect((await reattribute()).status).toBe(400)

    expect(retireMemories).not.toHaveBeenCalled()
    expect(repos.chats.updateMessage).not.toHaveBeenCalled()
    expect(repos.chats.update).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
    expect(enqueueConversationRender).not.toHaveBeenCalled()
  })

  it.each([['another seat', 'p1'], ['no seat', null]])('still moves a line that has %s', async (_name, participantId) => {
    const repos = prime([{ id: 'p1' }, { id: TARGET }], {
      getMessages: jest.fn().mockResolvedValue([buildMessage({ participantId })]),
    })
    repos.memories.findBySourceMessageId.mockResolvedValue([{ id: 'mem-1', keywords: [] }])

    const res = await reattribute()

    expect(res.status).toBe(200)
    expect(res.body.memoriesDeleted).toBe(1)
    expect(retireMemories).toHaveBeenCalledWith(['mem-1'], { reason: 'message-reattribution' })
    expect(repos.chats.updateMessage).toHaveBeenCalledWith(CHAT_ID, MESSAGE_ID, { participantId: TARGET })
  })
})

/** #954: the search chunks kept the old text until the chat's next turn. */
describe('the conversation render after a stored line changes (#954)', () => {
  const TARGET = '33333333-3333-4333-8333-333333333333'
  const enqueue = enqueueConversationRender as jest.Mock
  const reattribute = () => POST(
    { json: async () => ({ newParticipantId: TARGET }), url: 'http://localhost/api/test' } as never,
    params,
  )
  const CHANGES: Array<[string, () => Promise<unknown>, 'updateMessage' | 'deleteMessagesByIds']> = [
    ['an edit', () => PUT(putReq('edited'), params), 'updateMessage'],
    ['a delete', () => DELETE(deleteReq(), params), 'deleteMessagesByIds'],
    ['a re-attribution', reattribute, 'updateMessage'],
  ]

  function prime(chats: Record<string, any> = {}) {
    ;(getActionParam as jest.Mock).mockReturnValue('reattribute')
    const repos: any = buildRepos({
      chats: { findById: jest.fn().mockResolvedValue({ id: CHAT_ID, participants: [{ id: 'p1' }, { id: TARGET }] }), ...chats },
      memories: { findBySourceMessageId: jest.fn().mockResolvedValue([]) },
    })
    mockCtx = { user: { id: OWNER_ID }, repos }
    return repos
  }

  it.each(CHANGES)('%s queues one render of the chat, after the rows are written', async (_name, change, write) => {
    const repos = prime()

    const res: any = await change()

    expect(res.status).toBe(200)
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue).toHaveBeenCalledWith({ chatId: CHAT_ID })
    expect(enqueue.mock.invocationCallOrder[0]).toBeGreaterThan(repos.chats[write].mock.invocationCallOrder[0])
  })

  it.each(CHANGES)('%s stands when the render cannot be queued', async (_name, change, write) => {
    const repos = prime()
    enqueue.mockRejectedValueOnce(new Error('queue is shut'))

    const res: any = await change()

    expect(res.status).toBe(200)
    expect(repos.chats[write]).toHaveBeenCalledTimes(1)
  })

  it.each(CHANGES)('%s of an unknown message queues nothing', async (_name, change) => {
    prime({ findChatIdForMessage: jest.fn().mockResolvedValue(null) })

    const res: any = await change()

    expect(res.status).toBe(404)
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('a delete that stops to ask about memories queues nothing', async () => {
    const repos = prime()
    repos.memories.findBySourceMessageIds.mockResolvedValue([stored('m1', MESSAGE_ID), stored('m2', MESSAGE_ID)])

    const res: any = await DELETE(deleteReq(), params)

    expect(res.body.requiresConfirmation).toBe(true)
    expect(enqueue).not.toHaveBeenCalled()
  })
})

/**
 * #168: a body or query that is present and fails its schema is a 400. It must
 * never be read as "absent" — for the swipe that meant a billable regeneration,
 * for the delete it meant skipping the memory confirmation.
 */
describe('malformed input is a 400, not a fallback (#168)', () => {
  beforeEach(() => {
    ;(getActionParam as jest.Mock).mockReturnValue('swipe')
  })

  for (const swipeIndex of ['2', -1, 1.5]) {
    it(`rejects swipeIndex ${JSON.stringify(swipeIndex)} without calling a provider`, async () => {
      const repos = buildRepos()
      mockCtx = { user: { id: OWNER_ID }, repos }

      const res: any = await POST(
        { json: async () => ({ swipeIndex }), text: async () => JSON.stringify({ swipeIndex }), url: `http://localhost/api/test?${new URLSearchParams()}` } as never,
        params,
      )

      expect(res.status).toBe(400)
      expect(res.__kind).toBe('validationError')
      expect(regenerateMessageAsSwipe).not.toHaveBeenCalled()
    })
  }

  it('refuses a body that is present but not JSON, without regenerating (#220)', async () => {
    const repos = buildRepos()
    mockCtx = { user: { id: OWNER_ID }, repos }

    await expect(POST(
      { json: async () => { throw new SyntaxError('bad') }, text: async () => 'not-json{', url: `http://localhost/api/test?${new URLSearchParams()}` } as never,
      params,
    )).rejects.toMatchObject({ name: 'RequestBodyParseError' })
    expect(regenerateMessageAsSwipe).not.toHaveBeenCalled()
  })

  it('rejects an unknown memoryAction before touching the message', async () => {
    const repos = buildRepos({ memories: { findBySourceMessageIds: jest.fn().mockResolvedValue([stored('m1', MESSAGE_ID)]) } })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await DELETE(
      { url: `http://localhost/api/test?${new URLSearchParams('memoryAction=anything')}` } as never,
      params,
    )

    expect(res.status).toBe(400)
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
  })

  it('still asks for confirmation when memoryAction is absent', async () => {
    const repos = buildRepos({ memories: { findBySourceMessageIds: jest.fn().mockResolvedValue([stored('m1', MESSAGE_ID)]) } })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await DELETE(deleteReq(), params)

    expect(res.body.requiresConfirmation).toBe(true)
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
  })
})
