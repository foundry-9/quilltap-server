/**
 * Bug 228 — a chat imported under a fresh id must not reuse its bundle's
 * message ids.
 *
 * `chat_messages.id` is a global primary key. The `duplicate` conflict
 * strategy created the copy under a new chat id but inserted every message
 * under its original id, beside the original chat that still held them, so
 * every insert failed on `UNIQUE constraint failed: chat_messages.id` and the
 * copy landed empty. The default (non-`preserveIds`) path had the same hole
 * whenever the same bundle was imported twice.
 *
 * The repository stub below enforces the global uniqueness the way SQLite
 * does, so the failure reproduces without a database.
 */

import { createMockExportManifest, generateId } from '../../fixtures/test-factories'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn().mockReturnValue({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
  },
}))

import { executeImport } from '@/lib/import/quilltap-import-service'
import { remintChatMessageIds } from '@/lib/import/quilltap-import/message-id-remap'
import { importMemories } from '@/lib/import/quilltap-import/import-entities'
import { getRepositories } from '@/lib/repositories/factory'
import { insertTranscriptOver } from '../../../../helpers/insert-transcript'
import { sqliteError } from '../../../../helpers/sqlite-fault'
import { plainRepositoryMocks } from '../../../../helpers/plain-repository-mocks'

function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>()
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop]
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(null))
      return cache.get(prop)
    },
  })
}

const SOURCE_CHAT_ID = '11111111-1111-4111-8111-111111111111'
const USER_MSG = '22222222-2222-4222-8222-222222222221'
const REPLY_A = '22222222-2222-4222-8222-222222222222'
const REPLY_B = '22222222-2222-4222-8222-222222222223'
const HOST_RECORD = '22222222-2222-4222-8222-222222222224'
const ALICE = '33333333-3333-4333-8333-333333333333'
const ALICE_CHARACTER = '44444444-4444-4444-8444-444444444444'
const SWIPE_GROUP = `swipe-${REPLY_A}`

function message(id: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'message',
    id,
    role: 'USER',
    content: `content of ${id}`,
    attachments: [],
    createdAt: '2026-10-12T00:00:00.000Z',
    ...extra,
  }
}

function bundleChat() {
  return {
    id: SOURCE_CHAT_ID,
    userId: 'someone',
    title: 'The Clockwork Tea',
    participants: [{ id: ALICE }],
    tags: [],
    summaryAnchorMessageIds: [USER_MSG, REPLY_A, 'not-in-the-bundle'],
    otherExtractionWatermarkMessageId: REPLY_B,
    episodeExtractionWatermarkMessageId: REPLY_A,
    turnExtractionWatermarkMessageId: REPLY_B,
    courierCheckpoints: {
      [ALICE_CHARACTER]: { lastResolvedMessageId: REPLY_B, resolvedAt: '2026-10-12T00:05:00.000Z' },
    },
    messages: [
      message(USER_MSG),
      message(REPLY_A, { role: 'ASSISTANT', participantId: ALICE, swipeGroupId: SWIPE_GROUP, swipeIndex: 0 }),
      message(REPLY_B, { role: 'ASSISTANT', participantId: ALICE, swipeGroupId: SWIPE_GROUP, swipeIndex: 1 }),
      message(HOST_RECORD, { role: 'ASSISTANT', systemSender: 'host' }),
    ],
    createdAt: '2026-10-12T00:00:00.000Z',
    updatedAt: '2026-10-12T00:10:00.000Z',
  }
}

describe('executeImport — message ids of a chat imported under a fresh id (bug 228)', () => {
  /** Every chat row by id, and every message row by its (global) id. */
  let chats: Map<string, Record<string, unknown>>
  let messages: Map<string, { chatId: string; message: Record<string, unknown> }>
  let chatsCreate: jest.Mock
  let informsCreate: jest.Mock
  let annotationsCreate: jest.Mock
  let memoriesCreate: jest.Mock
  let setCursor: jest.Mock

  /** Refuse the Host's record of an inform, as a taken id would. */
  let refuseHost: boolean

  beforeEach(() => {
    jest.clearAllMocks()
    refuseHost = false
    chats = new Map()
    messages = new Map()

    chatsCreate = jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => {
      const id = (data.id as string | undefined) ?? opts?.id ?? generateId()
      const row = { ...data, id }
      chats.set(id, row)
      return row
    })
    const chatsRepo = repoStub({
      findById: jest.fn(async (id: string) => chats.get(id) ?? null),
      create: chatsCreate,
      insertTranscript: insertTranscriptOver((chatId, row) => {
        const msg = row as unknown as Record<string, unknown>
        if (refuseHost && msg.systemSender === 'host') throw sqliteError('SQLITE_CONSTRAINT_PRIMARYKEY')
        if (messages.has(row.id)) throw sqliteError('SQLITE_CONSTRAINT_PRIMARYKEY', 'UNIQUE constraint failed: chat_messages.id')
        messages.set(row.id, { chatId, message: msg })
      }),
      getMessages: jest.fn(async (chatId: string) =>
        [...messages.values()].filter((m) => m.chatId === chatId).map((m) => m.message)
      ),
    })
    memoriesCreate = jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => ({
      ...data,
      id: opts?.id ?? generateId(),
    }))
    const userRepos = new Proxy({} as Record<string, unknown>, {
      get(_t, prop: string) {
        if (prop === 'chats') return chatsRepo
        if (prop === 'memories') return repoStub({ create: memoriesCreate })
        if (prop === 'characters') {
          return repoStub({ findById: jest.fn(async (id: string) => (id === ALICE_CHARACTER ? { id } : null)) })
        }
        return repoStub()
      },
    })

    setCursor = jest.fn(async () => undefined)
    informsCreate = jest.fn(async (data: Record<string, unknown>) => ({ ...data, id: generateId() }))
    annotationsCreate = jest.fn(async (data: Record<string, unknown>) => ({ ...data, id: generateId() }))
    const globalRepos = new Proxy({} as Record<string, unknown>, {
      get(_t, prop: string) {
        if (prop === 'chatInforms') return repoStub({ create: informsCreate })
        if (prop === 'memoryExtractionCursors') return repoStub({ setCursor })
        if (prop === 'conversationAnnotations') return repoStub({ create: annotationsCreate })
        return repoStub()
      },
    })
    ;(getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos))
  })

  /** Seed the original chat and its messages, as on the exporting instance. */
  function seedOriginal() {
    const chat = bundleChat()
    chats.set(chat.id, { ...chat })
    for (const m of chat.messages) messages.set(m.id, { chatId: chat.id, message: m })
  }

  function archive() {
    return {
      manifest: createMockExportManifest({ exportType: 'chats' }),
      data: {
        chats: [bundleChat()],
        chatInforms: [
          {
            id: generateId(),
            chatId: SOURCE_CHAT_ID,
            batchId: 'batch-1',
            participantId: ALICE,
            contentMarkdown: 'The kettle is enchanted.',
            recordMessageId: HOST_RECORD,
            consumedAt: '2026-10-12T00:06:00.000Z',
            consumedByMessageId: REPLY_B,
            createdAt: '2026-10-12T00:04:00.000Z',
            updatedAt: '2026-10-12T00:06:00.000Z',
          },
        ],
        conversationAnnotations: [
          {
            id: generateId(),
            chatId: SOURCE_CHAT_ID,
            messageIndex: 1,
            sourceMessageId: REPLY_A,
            characterName: 'Alice',
            content: 'a note',
            createdAt: '2026-10-12T00:04:00.000Z',
            updatedAt: '2026-10-12T00:04:00.000Z',
          },
        ],
      },
    }
  }

  const copiesOf = () => [...chats.values()].filter((c) => c.id !== SOURCE_CHAT_ID)
  const messagesOf = (chatId: string) =>
    [...messages.values()].filter((m) => m.chatId === chatId).map((m) => m.message)

  it('duplicates a chat beside its original with every message, under fresh ids', async () => {
    seedOriginal()

    const result = await executeImport(generateId(), archive() as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    expect(result.warnings.filter((w) => w.includes('UNIQUE'))).toEqual([])
    expect(result.imported.chats).toBe(1)
    expect(result.imported.messages).toBe(4)

    const [copy] = copiesOf()
    expect(copy.title).toBe('The Clockwork Tea (imported)')
    const copied = messagesOf(copy.id as string)
    expect(copied).toHaveLength(4)
    const sourceIds = [USER_MSG, REPLY_A, REPLY_B, HOST_RECORD]
    for (const m of copied) expect(sourceIds).not.toContain(m.id)
    // The original is untouched.
    expect(messagesOf(SOURCE_CHAT_ID).map((m) => m.id)).toEqual(sourceIds)

    const [newUser, newA, newB, newHost] = copied.map((m) => m.id as string)

    // Swipe siblings stay grouped, under the reminted anchor.
    expect(copied[1].swipeGroupId).toBe(`swipe-${newA}`)
    expect(copied[2].swipeGroupId).toBe(`swipe-${newA}`)

    // Chat-row message references follow. One anchor names a message the
    // bundle does not carry: it is dropped, and the anchors that landed are
    // kept (decision §8.2 of the 4.13 import/restore spec).
    expect(copy.summaryAnchorMessageIds).toEqual([newUser, newA])
    // The fold passes' cursors follow their messages into memory_extraction_cursors.
    expect(copy).not.toHaveProperty('otherExtractionWatermarkMessageId')
    expect(copy).not.toHaveProperty('episodeExtractionWatermarkMessageId')
    expect(copy).not.toHaveProperty('turnExtractionWatermarkMessageId')
    expect(setCursor).toHaveBeenCalledWith(copy.id, 'other-fold', newB)
    expect(setCursor).toHaveBeenCalledWith(copy.id, 'episode-fold', newA)
    expect(setCursor).toHaveBeenCalledWith(copy.id, 'turn', newB)
    expect(copy.courierCheckpoints).toEqual({
      [ALICE_CHARACTER]: { lastResolvedMessageId: newB, resolvedAt: '2026-10-12T00:05:00.000Z' },
    })

    // Sidecars follow the copy's chat id and its messages.
    expect(informsCreate).toHaveBeenCalledTimes(1)
    expect(informsCreate.mock.calls[0][0]).toMatchObject({
      chatId: copy.id,
      recordMessageId: newHost,
      consumedByMessageId: newB,
    })
    expect(annotationsCreate.mock.calls[0][0]).toMatchObject({ chatId: copy.id, sourceMessageId: newA })
  })

  it('imports the same bundle twice without preserveIds and keeps every message both times', async () => {
    const options = { conflictStrategy: 'duplicate' as const, includeMemories: false, includeRelatedEntities: true }

    const first = await executeImport(generateId(), archive() as never, options)
    const second = await executeImport(generateId(), archive() as never, options)

    expect(first.imported.messages).toBe(4)
    expect(second.imported.messages).toBe(4)
    expect(second.warnings.filter((w) => w.includes('UNIQUE'))).toEqual([])

    const copies = copiesOf()
    expect(copies).toHaveLength(2)
    for (const copy of copies) expect(messagesOf(copy.id as string)).toHaveLength(4)
  })

  it('remaps a memory\'s sourceMessageId to the duplicated message', async () => {
    const idMaps = {
      characters: new Map([[ALICE_CHARACTER, ALICE_CHARACTER]]),
      chats: new Map([[SOURCE_CHAT_ID, 'chat-copy']]),
      projects: new Map(),
      tags: new Map(),
      preserveIdsSkips: new Set(),
      messages: new Map([[SOURCE_CHAT_ID, new Map([[REPLY_A, 'reply-a-copy']])]]),
    }
    const memory = {
      id: generateId(),
      characterId: ALICE_CHARACTER,
      chatId: SOURCE_CHAT_ID,
      sourceMessageId: REPLY_A,
      content: 'Alice likes tea.',
      summary: 'tea',
      tags: [],
      relatedMemoryIds: [],
      createdAt: '2026-10-12T00:04:00.000Z',
      updatedAt: '2026-10-12T00:04:00.000Z',
    }

    await importMemories(
      [memory] as never,
      { conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: true },
      idMaps as never,
      (getRepositories as jest.Mock)(),
      []
    )

    expect(memoriesCreate).toHaveBeenCalledTimes(1)
    expect(memoriesCreate.mock.calls[0][0]).toMatchObject({ chatId: 'chat-copy', sourceMessageId: 'reply-a-copy' })
  })

  it('keeps the summary when every anchor resolves', async () => {
    const bundle = archive() as { data: { chats: Array<Record<string, unknown>> } }
    bundle.data.chats[0].summaryAnchorMessageIds = [USER_MSG, REPLY_A]
    bundle.data.chats[0].contextSummary = 'Tea was poured.'
    bundle.data.chats[0].lastSummaryTurn = 2

    await executeImport(generateId(), bundle as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    const [copy] = copiesOf()
    const [newUser, newA] = messagesOf(copy.id as string).map((m) => m.id)
    expect(copy.summaryAnchorMessageIds).toEqual([newUser, newA])
    expect(copy.contextSummary).toBe('Tea was poured.')
    expect(copy.lastSummaryTurn).toBe(2)
  })

  it('keeps every message when one bundle chat repeats a message id', async () => {
    const bundle = archive() as { data: { chats: Array<{ messages: unknown[] }> } }
    bundle.data.chats[0].messages.push(message(USER_MSG, { content: 'the same id again' }))

    const result = await executeImport(generateId(), bundle as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    expect(result.imported.messages).toBe(5)
    expect(result.warnings.filter((w) => w.includes('UNIQUE'))).toEqual([])
  })

  it('keys sidecar remaps by chat when two bundle chats share message ids', async () => {
    const bundle = archive() as { data: { chats: Array<Record<string, unknown>>; chatInforms: Array<Record<string, unknown>> } }
    const twinId = '55555555-5555-4555-8555-555555555555'
    bundle.data.chats.push({ ...bundleChat(), id: twinId, title: 'The Twin' })

    await executeImport(generateId(), bundle as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    const first = copiesOf().find((c) => c.title === 'The Clockwork Tea')!
    const firstMessages = messagesOf(first.id as string)
    // The inform belongs to the first chat and must follow the first chat's ids.
    expect(informsCreate.mock.calls[0][0]).toMatchObject({
      chatId: first.id,
      recordMessageId: firstMessages[3].id,
      consumedByMessageId: firstMessages[2].id,
    })
  })

  it('does not point a sidecar at a message whose insert failed', async () => {
    seedOriginal()
    refuseHost = true

    const result = await executeImport(generateId(), archive() as never, {
      conflictStrategy: 'duplicate',
      includeMemories: false,
      includeRelatedEntities: true,
    })

    expect(result.imported.messages).toBe(3)
    // The inform's Host record never landed in the copy, so the row is dropped.
    expect(informsCreate).not.toHaveBeenCalled()
    expect(result.warnings.some((w) => w.includes(HOST_RECORD))).toBe(true)
  })

  it('keeps source message ids under preserveIds', async () => {
    const result = await executeImport(generateId(), archive() as never, {
      conflictStrategy: 'skip',
      includeMemories: false,
      includeRelatedEntities: true,
      preserveIds: true,
    })

    expect(result.imported.messages).toBe(4)
    expect(messagesOf(SOURCE_CHAT_ID).map((m) => m.id)).toEqual([USER_MSG, REPLY_A, REPLY_B, HOST_RECORD])
  })
})

describe('remintChatMessageIds', () => {
  it('keeps an opaque swipe group key that names no message', () => {
    let n = 0
    const { messages } = remintChatMessageIds(
      {},
      [message(REPLY_A, { swipeGroupId: 'swipe-3' })] as never,
      () => `new-${++n}`
    )
    expect(messages[0]).toMatchObject({ id: 'new-1', swipeGroupId: 'swipe-3' })
  })

  it('gives every occurrence of a repeated id its own new id, mapping references to the first', () => {
    let n = 0
    const result = remintChatMessageIds(
      { summaryAnchorMessageIds: [USER_MSG] },
      [message(USER_MSG), message(USER_MSG)] as never,
      () => `new-${++n}`
    )
    expect(result.messages.map((m) => m.id)).toEqual(['new-1', 'new-2'])
    expect(result.chatPatch.summaryAnchorMessageIds).toEqual(['new-1'])
  })

  it('keeps a bare swipe group key even when it equals a message id', () => {
    const { messages } = remintChatMessageIds(
      {},
      [message(REPLY_A, { swipeGroupId: REPLY_A })] as never,
      () => 'new'
    )
    expect(messages[0]).toMatchObject({ swipeGroupId: REPLY_A })
  })

  it('reads Courier checkpoints carried as a JSON string', () => {
    const result = remintChatMessageIds(
      {
        courierCheckpoints: JSON.stringify({
          c: { lastResolvedMessageId: REPLY_B, resolvedAt: 'x' },
        }) as never,
      },
      [message(REPLY_B)] as never,
      () => 'new-b'
    )
    expect(result.chatPatch.courierCheckpoints).toEqual({ c: { lastResolvedMessageId: 'new-b', resolvedAt: 'x' } })
  })

  it('moves the waiting turns a checkpoint and a parked bundle name, and keeps an id it does not know', () => {
    const newIds = ['new-a', 'new-b']
    const result = remintChatMessageIds(
      { courierCheckpoints: { c: { lastResolvedMessageId: REPLY_A, renderedAt: 'x', stillParked: [REPLY_B, 'gone'] } } },
      [
        message(REPLY_A),
        message(REPLY_B, { pendingExternalDelivery: { informRowIds: [], mailAlertsOwed: null, stillParked: [REPLY_A, 'gone'] } }),
      ] as never,
      () => newIds.shift()!
    )
    expect(result.chatPatch.courierCheckpoints).toEqual({
      c: { lastResolvedMessageId: 'new-a', renderedAt: 'x', stillParked: ['new-b', 'gone'] },
    })
    expect(result.messages[1]).toMatchObject({ pendingExternalDelivery: { stillParked: ['new-a', 'gone'] } })
  })

  it('drops Courier checkpoints it cannot read', () => {
    const result = remintChatMessageIds({ courierCheckpoints: 'not json' as never }, [] as never)
    expect(result.chatPatch.courierCheckpoints).toBeNull()
  })

  it('nulls unresolvable watermarks and checkpoints, and leaves absent fields absent', () => {
    const result = remintChatMessageIds(
      {
        otherExtractionWatermarkMessageId: 'gone',
        episodeExtractionWatermarkMessageId: 'gone',
        turnExtractionWatermarkMessageId: 'gone',
        courierCheckpoints: { c: { lastResolvedMessageId: 'gone', resolvedAt: 'x' } },
      },
      [message(USER_MSG)] as never
    )
    expect(result.chatPatch).toEqual({
      otherExtractionWatermarkMessageId: null,
      episodeExtractionWatermarkMessageId: null,
      turnExtractionWatermarkMessageId: null,
      courierCheckpoints: null,
    })
    expect(result.droppedRefs).toBe(4)
    expect('summaryAnchorMessageIds' in result.chatPatch).toBe(false)
  })
})
