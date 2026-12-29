/**
 * The message funnel is where a transcript change is announced.
 *
 * `addMessage` / `updateMessage` / `deleteMessagesByIds` are the single write
 * path for every message in the system —
 * a composer send, an Aurora wardrobe note, a Lantern backdrop announcement, a
 * Commonplace whisper and its later sweep. Each one must do two things
 * together: bump the chat's `transcriptVersion`, and publish
 * `{topic:'chats', id}` so an open Salon tab knows to look again.
 *
 * They must stay together. A hint without a bump would be answered "unchanged"
 * by the conditional read and the change would never reach the display; a bump
 * without a hint would sit in the database until something else happened to
 * trigger a read — which is exactly the bug this feature exists to close.
 *
 * The bump must also be an atomic `SET v = v + 1` rather than a read-then-write
 * of a snapshot. Two messages landing together would otherwise both compute the
 * same next value, and a tab that read in between would be told "unchanged" for
 * the second one — the very failure this counter exists to prevent.
 *
 * Design of record: docs/developer/features/complete/salon-realtime-transcript.md
 */

import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'
import type { ChatEvent, ChatMetadata } from '@/lib/schemas/types'

const publishRealtime = jest.fn()
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => publishRealtime(...args),
}))

// The delete goes to the main connection itself, in one transaction (#1122);
// this stands for it over `rows`, with no extraction cursors in the database.
jest.mock('@/lib/database/unit-of-work', () => ({
  unitOfWork: (_target: string, _who: string, work: (tx: { db: unknown }) => unknown) => work({ db: {
    prepare: () => ({
      get: () => undefined,
      run: (_chatId: string, ...ids: string[]) => {
        const before = rows.length
        rows = rows.filter((r) => !ids.includes(r.id as string))
        return { changes: before - rows.length }
      },
    }),
  } }),
}))

const NOW = '2026-09-11T12:49:25.818Z'
const CHAT_ID = '00000000-0000-4000-8000-00000000c0a7'
const MESSAGE_ID = '00000000-0000-4000-8000-000000000001'

let rows: Record<string, unknown>[]
let ctx: ChatOpsContext
let messagesCollection: { insertOne: jest.Mock; find: jest.Mock; countDocuments: jest.Mock }
let updates: Array<Partial<ChatMetadata>>
/** Every `updateOne` issued against the `chats` row itself. */
let chatRowWrites: Array<Record<string, unknown>>

/** `null` stands for a chat row that predates the counter column. */
function makeOps(startingVersion: number | null = 7): ChatMessagesOps {
  rows = []
  updates = []
  chatRowWrites = []
  publishRealtime.mockClear()

  const collection = {
    insertOne: jest.fn(async (doc: Record<string, unknown>) => {
      rows.push(doc)
      return doc
    }),
    find: jest.fn(async () => rows),
    countDocuments: jest.fn(async () => rows.length),
    findOne: jest.fn(async () => rows.find((r) => r.id === MESSAGE_ID) ?? null),
    updateOne: jest.fn(async () => ({})),
    deleteMany: jest.fn(async () => {
      const deletedCount = rows.length
      rows = []
      return { deletedCount, acknowledged: true }
    }),
  }

  messagesCollection = collection

  const chatCollection = {
    updateOne: jest.fn(async (_filter: unknown, update: Record<string, unknown>) => {
      chatRowWrites.push(update)
      return {}
    }),
  }

  ctx = {
    findById: jest.fn(async () => ({
      id: CHAT_ID,
      participants: [],
      transcriptVersion: startingVersion ?? undefined,
    }) as unknown as ChatMetadata),
    readValidForUpdate: jest.fn(async () => null),
    update: jest.fn(async (_id: string, data: Partial<ChatMetadata>) => {
      updates.push(data)
      return null
    }),
    getCollection: jest.fn(async () => chatCollection as never),
    getMessagesCollection: jest.fn(async () => collection as never),
    generateId: () => MESSAGE_ID,
    getCurrentTimestamp: () => NOW,
  }

  return new ChatMessagesOps(ctx)
}

function msg(overrides: Record<string, unknown> = {}): ChatEvent {
  return {
    type: 'message',
    id: MESSAGE_ID,
    role: 'ASSISTANT',
    content: 'hello',
    createdAt: NOW,
    ...overrides,
  } as unknown as ChatEvent
}

/** Every atomic counter bump this write issued, in order. */
function bumps(): Array<Record<string, unknown>> {
  return chatRowWrites
    .map((w) => (w as { $inc?: Record<string, unknown> }).$inc)
    .filter((inc): inc is Record<string, unknown> => Boolean(inc))
}

/** No metadata patch may carry the counter — Zod would strip it anyway. */
function metadataPatchesCarryingVersion(): number {
  return updates.filter((u) => 'transcriptVersion' in (u as Record<string, unknown>)).length
}

describe('the funnel bumps and announces together', () => {
  it('addMessage', async () => {
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, msg())
    expect(bumps()).toEqual([{ transcriptVersion: 1 }])
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('addMessage — a system event, without reading the chat or its transcript', async () => {
    // A restore adds a chat's events one at a time, and what each one reads adds
    // up (#989). No chat field depends on an event.
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, {
      type: 'system',
      id: MESSAGE_ID,
      systemEventType: 'CONTEXT_SUMMARY',
      description: 'Folded the summary',
      createdAt: NOW,
    } as ChatEvent)

    expect(messagesCollection.insertOne).toHaveBeenCalledTimes(1)
    expect(messagesCollection.find).not.toHaveBeenCalled()
    expect(messagesCollection.countDocuments).not.toHaveBeenCalled()
    expect(ctx.findById).not.toHaveBeenCalled()
    expect(updates).toEqual([])
    expect(bumps()).toEqual([{ transcriptVersion: 1 }])
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('addMessage — a message recounts the lines, and reads none', async () => {
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, msg())
    expect(messagesCollection.countDocuments).toHaveBeenCalledTimes(1)
    expect(messagesCollection.find).not.toHaveBeenCalled()
    expect(updates).toEqual([expect.objectContaining({ messageCount: 1, lastMessageAt: NOW, updatedAt: NOW })])
  })

  it('updateMessage — an edited row is a transcript change', async () => {
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, msg())
    publishRealtime.mockClear()
    updates.length = 0
    chatRowWrites.length = 0

    await ops.updateMessage(CHAT_ID, MESSAGE_ID, { content: 'edited' } as Partial<ChatEvent>)
    expect(bumps()).toEqual([{ transcriptVersion: 1 }])
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('updateMessage — says nothing when the message is not there', async () => {
    const ops = makeOps()
    await ops.updateMessage(CHAT_ID, 'no-such-message', { content: 'x' } as Partial<ChatEvent>)
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('deleteMessagesByIds — a swept whisper', async () => {
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, msg())
    publishRealtime.mockClear()
    updates.length = 0
    chatRowWrites.length = 0

    await ops.deleteMessagesByIds(CHAT_ID, [MESSAGE_ID])
    expect(bumps()).toEqual([{ transcriptVersion: 1 }])
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('deleteMessagesByIds — says nothing when nothing was removed', async () => {
    const ops = makeOps()
    // The count is the claim every caller reports from — the Commonplace sweep
    // logs "swept N" — so a miss must return 0, not the number of ids asked
    // about, and must leave the counter alone (bug 142).
    const removed = await ops.deleteMessagesByIds(CHAT_ID, ['no-such-message'])
    expect(removed).toBe(0)
    expect(bumps()).toEqual([])
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('deleteMessagesByIds — a batch that removes some of what it asked about still announces', async () => {
    // The mixed case is the one to keep: one id landed, so the transcript did
    // change and every open tab has to hear about it — exactly once.
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, msg())
    publishRealtime.mockClear()
    updates.length = 0
    chatRowWrites.length = 0

    const removed = await ops.deleteMessagesByIds(CHAT_ID, [MESSAGE_ID, 'no-such-message'])
    expect(removed).toBe(1)
    expect(bumps()).toEqual([{ transcriptVersion: 1 }])
    expect(publishRealtime).toHaveBeenCalledTimes(1)
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('never writes the counter through a metadata patch', async () => {
    // The column is deliberately outside ChatMetadataSchema, so a repository
    // update — which rewrites the whole validated row from a snapshot it read
    // moments earlier — cannot rewind it. A patch carrying the counter would
    // mean that protection had been given up.
    const ops = makeOps()
    await ops.addMessage(CHAT_ID, msg())
    expect(metadataPatchesCarryingVersion()).toBe(0)
  })

  it('bumps relative to the stored value, never to a snapshot it read', async () => {
    // Two writes landing together must leave the counter two ahead, not one.
    // Computing `snapshot + 1` twice would leave a tab that read in between
    // being told "unchanged" for the second message.
    const ops = makeOps()
    await Promise.all([
      ops.addMessage(CHAT_ID, msg()),
      ops.addMessage(CHAT_ID, msg({ id: '00000000-0000-4000-8000-000000000009' })),
    ])
    expect(bumps()).toEqual([{ transcriptVersion: 1 }, { transcriptVersion: 1 }])
  })
})
