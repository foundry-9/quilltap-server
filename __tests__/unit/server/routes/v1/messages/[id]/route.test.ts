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
 * These tests pin: (1) edits/deletes NEVER call clearMessages/addMessage, only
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
}))

import { PUT, DELETE, POST } from '@/server/routes/v1/messages/[id]/route'
import { regenerateMessageAsSwipe } from '@/lib/services/chat-message/regenerate-swipe.service'
import { getActionParam } from '@/lib/api/middleware'
import { retireMemories } from '@/lib/memory/retire'
import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary'
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service'

const MESSAGE_ID = 'msg-1'
const CHAT_ID = 'chat-1'
const OWNER_ID = 'user-1'

function buildMessage(overrides: Record<string, any> = {}) {
  return { type: 'message', id: MESSAGE_ID, content: 'original', participantId: 'p1', ...overrides }
}

function buildRepos(overrides: Record<string, any> = {}) {
  return {
    chats: {
      findChatIdForMessage: jest.fn().mockResolvedValue(CHAT_ID),
      findById: jest.fn().mockResolvedValue({ id: CHAT_ID }),
      getMessages: jest.fn().mockResolvedValue([buildMessage()]),
      updateMessage: jest.fn().mockResolvedValue(buildMessage({ content: 'edited' })),
      deleteMessagesByIds: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      // Legacy clear-and-rewrite ops — must never be touched by the new path.
      clearMessages: jest.fn().mockResolvedValue(undefined),
      addMessage: jest.fn().mockResolvedValue(undefined),
      ...overrides.chats,
    },
    memories: {
      countBySourceMessageIds: jest.fn().mockResolvedValue(0),
      ...overrides.memories,
    },
  }
}

function putReq(content: string) {
  return { json: async () => ({ content }) } as never
}

function deleteReq() {
  return { url: `http://localhost/api/test?${new URLSearchParams()}` } as never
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
    expect(repos.chats.clearMessages).not.toHaveBeenCalled()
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
    expect(repos.chats.clearMessages).not.toHaveBeenCalled()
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
    expect(repos.chats.clearMessages).not.toHaveBeenCalled()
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
    repos.memories.countBySourceMessageIds.mockResolvedValue(2)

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
    const repos = buildRepos({ memories: { countBySourceMessageIds: jest.fn().mockResolvedValue(3) } })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await DELETE(
      { url: `http://localhost/api/test?${new URLSearchParams('memoryAction=anything')}` } as never,
      params,
    )

    expect(res.status).toBe(400)
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
  })

  it('still asks for confirmation when memoryAction is absent', async () => {
    const repos = buildRepos({ memories: { countBySourceMessageIds: jest.fn().mockResolvedValue(3) } })
    mockCtx = { user: { id: OWNER_ID }, repos }

    const res: any = await DELETE(deleteReq(), params)

    expect(res.body.requiresConfirmation).toBe(true)
    expect(repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
  })
})
