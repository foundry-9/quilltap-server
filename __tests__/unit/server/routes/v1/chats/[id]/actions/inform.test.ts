/**
 * Tests for the Salon's **Inform** actions —
 * `POST ?action=inform`, `GET ?action=informs`, `POST ?action=cancel-inform`.
 *
 * Three things here are easy to get subtly wrong and expensive to notice later:
 * who counts as a seat that can be informed, whether the transcript's record is
 * public or whispered (coverage decides, not how the operator clicked), and
 * what a cancel is allowed to take back once somebody has already read the
 * passage. Each of those is pinned down below.
 */

import type { FakeRepositories } from '@/__tests__/helpers/fake-repositories'

// Uses global jest (not @jest/globals) for proper SWC mock hoisting

jest.mock('@/lib/logger', () => {
  const mock: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

jest.mock('@/lib/services/announcer/writer', () => ({
  postInformRecord: jest.fn(),
}))

jest.mock('@/lib/services/announcer/audience', () => ({
  resolveAnnouncementAudience: jest.fn(),
}))

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}))

const {
  handleInform,
  handleGetInforms,
  handleCancelInform,
} = require('@/server/routes/v1/chats/[id]/actions/inform')
const { postInformRecord } = require('@/lib/services/announcer/writer')
const { resolveAnnouncementAudience } = require('@/lib/services/announcer/audience')
const { publishRealtime } = require('@/lib/realtime/bus')
const { fakeRepositories } = require('@/__tests__/helpers/fake-repositories')

const CHAT_ID = '3f1c9f4a-1111-4a2b-9c3d-000000000001'
const ALICE = '3f1c9f4a-1111-4a2b-9c3d-00000000000a'
const BOB = '3f1c9f4a-1111-4a2b-9c3d-00000000000b'
const OPERATOR = '3f1c9f4a-1111-4a2b-9c3d-00000000000c'
const DEPARTED = '3f1c9f4a-1111-4a2b-9c3d-00000000000d'
const BATCH_ID = '3f1c9f4a-1111-4a2b-9c3d-00000000000e'
const RECORD_ID = '3f1c9f4a-1111-4a2b-9c3d-00000000000f'

const BODY = 'You notice the clock has stopped.'

function makeRequest(body: unknown): any {
  return { json: async () => body }
}

function makeChat(overrides: Record<string, unknown> = {}) {
  return {
    id: CHAT_ID,
    participants: [
      { id: ALICE, type: 'CHARACTER', controlledBy: 'llm', status: 'active', removedAt: null },
      { id: BOB, type: 'CHARACTER', controlledBy: 'llm', status: 'silent', removedAt: null },
      { id: OPERATOR, type: 'CHARACTER', controlledBy: 'user', status: 'active', removedAt: null },
      { id: DEPARTED, type: 'CHARACTER', controlledBy: 'llm', status: 'removed', removedAt: '2026-01-01T00:00:00.000Z' },
    ],
    ...overrides,
  }
}

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'row-1',
    chatId: CHAT_ID,
    batchId: BATCH_ID,
    participantId: ALICE,
    contentMarkdown: BODY,
    recordMessageId: RECORD_ID,
    createdAt: '2026-01-01T21:14:00.000Z',
    updatedAt: '2026-01-01T21:14:00.000Z',
    consumedAt: null,
    consumedByMessageId: null,
    ...overrides,
  }
}

describe('chats [id] inform actions', () => {
  let ctx: any
  let fake: FakeRepositories

  beforeEach(() => {
    jest.clearAllMocks()

    postInformRecord.mockImplementation(async ({ messageId }: any) => ({ id: messageId, type: 'message' }))
    // Default: every requested id is a live participant of this chat.
    resolveAnnouncementAudience.mockImplementation(async (_chatId: string, requested: string[] | null) => ({
      targetParticipantIds: requested && requested.length > 0 ? [...new Set(requested)] : null,
      targetNames: [],
      unknownIds: [],
    }))

    fake = fakeRepositories({
      chats: {
        findById: jest.fn().mockResolvedValue(makeChat()),
        deleteMessagesByIds: jest.fn().mockResolvedValue(1),
      },
      chatInforms: {
        createBatch: jest.fn().mockImplementation(async ({ participantIds }: any) =>
          participantIds.map((participantId: string, i: number) =>
            makeRow({ id: `row-${i}`, participantId }),
          ),
        ),
        findPendingBatches: jest.fn().mockResolvedValue([]),
        findByBatchId: jest.fn().mockResolvedValue([]),
        deletePendingByBatch: jest.fn().mockResolvedValue(0),
        clearRecordMessage: jest.fn().mockResolvedValue(2),
      },
    })
    ctx = { user: { id: 'user-1' }, repos: fake.container }
  })

  // ==========================================================================
  // POST ?action=inform
  // ==========================================================================

  describe('handleInform', () => {
    it('404s when the chat is gone', async () => {
      ctx.repos.chats.findById.mockResolvedValue(null)

      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: null }),
        CHAT_ID,
        ctx,
      )

      expect(res.status).toBe(404)
      expect(ctx.repos.chatInforms.createBatch).not.toHaveBeenCalled()
    })

    it('null targets reach every eligible seat, silent ones included, and post a public record', async () => {
      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: null }),
        CHAT_ID,
        ctx,
      )
      const body = await res.json()

      expect(res.status).toBe(201)
      // Alice and silent Bob — never the operator's seat, never the departed one.
      expect(ctx.repos.chatInforms.createBatch).toHaveBeenCalledWith({
        chatId: CHAT_ID,
        contentMarkdown: BODY,
        participantIds: [ALICE, BOB],
        recordMessageId: expect.any(String),
        permanent: false,
      })
      // The record is posted under the id the rows were stored with.
      const { recordMessageId } = ctx.repos.chatInforms.createBatch.mock.calls[0][0]
      expect(postInformRecord).toHaveBeenCalledWith({
        chatId: CHAT_ID,
        contentMarkdown: BODY,
        targetParticipantIds: null,
        messageId: recordMessageId,
      })
      expect(ctx.repos.chatInforms.clearRecordMessage).not.toHaveBeenCalled()
      expect(body.batchId).toBe(BATCH_ID)
      expect(body.targetParticipantIds).toBeNull()
    })

    it('an explicit list covering every eligible seat still posts a PUBLIC record', async () => {
      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: [ALICE, BOB] }),
        CHAT_ID,
        ctx,
      )
      const body = await res.json()

      expect(res.status).toBe(201)
      expect(postInformRecord).toHaveBeenCalledWith(
        expect.objectContaining({ targetParticipantIds: null }),
      )
      expect(body.targetParticipantIds).toBeNull()
    })

    it('passes a standing inform through to the batch and the response', async () => {
      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: [ALICE], permanent: true }),
        CHAT_ID,
        ctx,
      )
      const body = await res.json()

      expect(res.status).toBe(201)
      expect(ctx.repos.chatInforms.createBatch).toHaveBeenCalledWith(
        expect.objectContaining({ participantIds: [ALICE], permanent: true }),
      )
      expect(body.permanent).toBe(true)
    })

    it('a subset whispers the record to just those seats', async () => {
      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: [ALICE] }),
        CHAT_ID,
        ctx,
      )
      const body = await res.json()

      expect(res.status).toBe(201)
      expect(postInformRecord).toHaveBeenCalledWith(
        expect.objectContaining({ targetParticipantIds: [ALICE] }),
      )
      expect(ctx.repos.chatInforms.createBatch).toHaveBeenCalledWith(
        expect.objectContaining({ participantIds: [ALICE] }),
      )
      expect(body.targetParticipantIds).toEqual([ALICE])
    })

    it('400s on an id that is not a participant of this chat', async () => {
      resolveAnnouncementAudience.mockResolvedValue({
        targetParticipantIds: null,
        targetNames: [],
        unknownIds: [DEPARTED],
      })

      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: [DEPARTED] }),
        CHAT_ID,
        ctx,
      )

      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain(DEPARTED)
      expect(ctx.repos.chatInforms.createBatch).not.toHaveBeenCalled()
    })

    it('400s on a user-controlled seat, naming it', async () => {
      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: [ALICE, OPERATOR] }),
        CHAT_ID,
        ctx,
      )

      expect(res.status).toBe(400)
      expect((await res.json()).error).toContain(OPERATOR)
      expect(postInformRecord).not.toHaveBeenCalled()
      expect(ctx.repos.chatInforms.createBatch).not.toHaveBeenCalled()
    })

    it('400s when the room has nobody an LLM speaks for', async () => {
      ctx.repos.chats.findById.mockResolvedValue(
        makeChat({
          participants: [
            { id: OPERATOR, type: 'CHARACTER', controlledBy: 'user', status: 'active', removedAt: null },
          ],
        }),
      )

      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: null }),
        CHAT_ID,
        ctx,
      )

      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('No LLM-controlled seat to inform.')
    })

    it('keeps the batch when the record cannot be written, and takes the record off its rows', async () => {
      postInformRecord.mockResolvedValue(null)

      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: null }),
        CHAT_ID,
        ctx,
      )
      const body = await res.json()

      expect(res.status).toBe(201)
      expect(ctx.repos.chatInforms.clearRecordMessage).toHaveBeenCalledWith(CHAT_ID, BATCH_ID)
      expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
      expect(body.message).toBeNull()
      expect(body.batchId).toBe(BATCH_ID)
    })

    it('reports the batch as sent when the record cannot be taken off its rows either', async () => {
      postInformRecord.mockResolvedValue(null)
      fake.failWrite('chatInforms', 'clearRecordMessage')

      const res = await handleInform(
        makeRequest({ contentMarkdown: BODY, targetParticipantIds: null }),
        CHAT_ID,
        ctx,
      )

      expect(res.status).toBe(201)
      expect((await res.json()).batchId).toBe(BATCH_ID)
      expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
    })

    it('posts no record when the batch cannot be stored', async () => {
      fake.failWrite('chatInforms', 'createBatch')

      await expect(
        handleInform(makeRequest({ contentMarkdown: BODY, targetParticipantIds: null }), CHAT_ID, ctx),
      ).rejects.toMatchObject({ code: 'SQLITE_IOERR' })

      expect(postInformRecord).not.toHaveBeenCalled()
    })
  })

  // ==========================================================================
  // GET ?action=informs
  // ==========================================================================

  describe('handleGetInforms', () => {
    it('returns the pending batches', async () => {
      ctx.repos.chatInforms.findPendingBatches.mockResolvedValue([
        {
          batchId: BATCH_ID,
          contentMarkdown: BODY,
          createdAt: '2026-01-01T21:14:00.000Z',
          recordMessageId: RECORD_ID,
          pendingParticipantIds: [ALICE, BOB],
        },
      ])

      const res = await handleGetInforms(CHAT_ID, ctx)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body.batches).toHaveLength(1)
      expect(body.batches[0].pendingParticipantIds).toEqual([ALICE, BOB])
    })

    it('filters seats that have left, and drops a batch left with nobody', async () => {
      ctx.repos.chatInforms.findPendingBatches.mockResolvedValue([
        {
          batchId: BATCH_ID,
          contentMarkdown: BODY,
          createdAt: '2026-01-01T21:14:00.000Z',
          recordMessageId: RECORD_ID,
          pendingParticipantIds: [ALICE, DEPARTED],
        },
        {
          batchId: 'batch-2',
          contentMarkdown: 'gone',
          createdAt: '2026-01-01T21:15:00.000Z',
          recordMessageId: null,
          pendingParticipantIds: [DEPARTED],
        },
      ])

      const res = await handleGetInforms(CHAT_ID, ctx)
      const body = await res.json()

      expect(body.batches).toHaveLength(1)
      expect(body.batches[0].pendingParticipantIds).toEqual([ALICE])
    })

    it('404s when the chat is gone', async () => {
      ctx.repos.chats.findById.mockResolvedValue(null)
      const res = await handleGetInforms(CHAT_ID, ctx)
      expect(res.status).toBe(404)
    })
  })

  // ==========================================================================
  // POST ?action=cancel-inform
  // ==========================================================================

  describe('handleCancelInform', () => {
    it('takes the record with it when nobody has read the passage', async () => {
      ctx.repos.chatInforms.findByBatchId.mockResolvedValue([
        makeRow({ id: 'row-0', participantId: ALICE }),
        makeRow({ id: 'row-1', participantId: BOB }),
      ])
      ctx.repos.chatInforms.deletePendingByBatch.mockResolvedValue(2)

      const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), CHAT_ID, ctx)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body).toEqual({ success: true, removed: 2, recordDeleted: true })
      expect(ctx.repos.chats.deleteMessagesByIds).toHaveBeenCalledWith(CHAT_ID, [RECORD_ID])
      expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
    })

    it('keeps the record once any seat has consumed its row', async () => {
      ctx.repos.chatInforms.findByBatchId.mockResolvedValue([
        makeRow({ id: 'row-0', participantId: ALICE, consumedAt: '2026-01-01T21:20:00.000Z', consumedByMessageId: 'msg-1' }),
        makeRow({ id: 'row-1', participantId: BOB }),
      ])
      ctx.repos.chatInforms.deletePendingByBatch.mockResolvedValue(1)

      const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), CHAT_ID, ctx)
      const body = await res.json()

      expect(body).toEqual({ success: true, removed: 1, recordDeleted: false })
      expect(ctx.repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
      expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
    })

    it('withdraws a standing batch already delivered, keeping its record', async () => {
      ctx.repos.chatInforms.findByBatchId.mockResolvedValue([
        makeRow({ id: 'row-0', participantId: ALICE, permanent: true, consumedAt: '2026-01-01T21:20:00.000Z', consumedByMessageId: 'msg-1' }),
        makeRow({ id: 'row-1', participantId: BOB, permanent: true }),
      ])
      ctx.repos.chatInforms.deletePendingByBatch.mockResolvedValue(2)

      const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), CHAT_ID, ctx)
      const body = await res.json()

      expect(body).toEqual({ success: true, removed: 2, recordDeleted: false })
      expect(ctx.repos.chats.deleteMessagesByIds).not.toHaveBeenCalled()
    })

    it('still answers when the record message refuses to go', async () => {
      ctx.repos.chatInforms.findByBatchId.mockResolvedValue([makeRow()])
      ctx.repos.chatInforms.deletePendingByBatch.mockResolvedValue(1)
      ctx.repos.chats.deleteMessagesByIds.mockRejectedValue(new Error('locked'))

      const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), CHAT_ID, ctx)
      const body = await res.json()

      expect(res.status).toBe(200)
      expect(body).toEqual({ success: true, removed: 1, recordDeleted: false })
      expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
    })

    it('404s on an unknown batch', async () => {
      ctx.repos.chatInforms.findByBatchId.mockResolvedValue([])

      const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), CHAT_ID, ctx)

      expect(res.status).toBe(404)
      expect(ctx.repos.chatInforms.deletePendingByBatch).not.toHaveBeenCalled()
    })

    describe('with two chats holding one batch id', () => {
      const COPY_ID = '3f1c9f4a-1111-4a2b-9c3d-000000000002'
      const COPY_RECORD_ID = '3f1c9f4a-1111-4a2b-9c3d-000000000010'
      let stored: ReturnType<typeof makeRow>[]

      beforeEach(() => {
        stored = [
          makeRow({ id: 'row-0' }),
          makeRow({ id: 'row-1', participantId: BOB }),
          makeRow({ id: 'copy-0', chatId: COPY_ID, recordMessageId: COPY_RECORD_ID }),
        ]
        const inBatch = (chatId: string, batchId: string) => (row: ReturnType<typeof makeRow>) =>
          row.chatId === chatId && row.batchId === batchId
        ctx.repos.chatInforms.findByBatchId.mockImplementation(async (chatId: string, batchId: string) =>
          stored.filter(inBatch(chatId, batchId)))
        ctx.repos.chatInforms.deletePendingByBatch.mockImplementation(async (chatId: string, batchId: string) => {
          const before = stored.length
          stored = stored.filter((row) => !inBatch(chatId, batchId)(row))
          return before - stored.length
        })
      })

      it.each([
        ['the original', CHAT_ID, 2, RECORD_ID, ['copy-0']],
        ['the copy', COPY_ID, 1, COPY_RECORD_ID, ['row-0', 'row-1']],
      ])('withdraws the rows of %s and leaves the other', async (_which, chatId, removed, recordId, left) => {
        const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), chatId, ctx)

        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ success: true, removed, recordDeleted: true })
        expect(ctx.repos.chats.deleteMessagesByIds).toHaveBeenCalledWith(chatId, [recordId])
        expect(stored.map((row) => row.id)).toEqual(left)
      })

      it('404s in a chat that has no row of the batch, and touches neither', async () => {
        const res = await handleCancelInform(makeRequest({ batchId: BATCH_ID }), 'a-third-chat', ctx)

        expect(res.status).toBe(404)
        expect(stored).toHaveLength(3)
        expect(ctx.repos.chatInforms.deletePendingByBatch).not.toHaveBeenCalled()
      })
    })
  })
})
