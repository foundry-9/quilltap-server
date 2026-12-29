/**
 * Search-and-replace is the one message-writing path outside the funnel.
 *
 * `ChatSearchReplaceOps.replaceInMessages` rewrites `chat_messages` rows
 * directly — it does not go through add/update/delete — so nothing in
 * `ChatMessagesOps` sees it happen. Without an explicit announcement the
 * transcript counter would not move and the realtime hint would never fly, so
 * an open Salon would go on being told "unchanged" while every line it is
 * displaying had its text rewritten underneath it.
 *
 * Design of record: docs/developer/features/complete/salon-realtime-transcript.md
 */

import { ChatMessagesOps } from '@/lib/database/repositories/chats-messages.ops'
import { ChatSearchReplaceOps } from '@/lib/database/repositories/chats-search.ops'
import { PartialMessageReplaceError } from '@/lib/search-replace/message-plan'
import type { ChatOpsContext } from '@/lib/database/repositories/chats-ops-context'
import type { ChatMetadata } from '@/lib/schemas/types'

const publishRealtime = jest.fn()
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => publishRealtime(...args),
}))

const NOW = '2026-09-11T12:49:25.818Z'
const CHAT_ID = '00000000-0000-4000-8000-00000000c0a7'

let chatRowWrites: Array<Record<string, unknown>>

type Row = Record<string, unknown>

/**
 * @param messages The rows the chat's first read returns.
 * @param stored The rows as they stand when each comes to be written: the same
 *   ones, unless the test has another request change them meanwhile.
 */
function makeOps(messages: Row[], stored: Row[] = messages) {
  chatRowWrites = []
  publishRealtime.mockClear()

  const messagesCollection = {
    insertOne: jest.fn(async () => ({})),
    find: jest.fn(async () => messages),
    findOne: jest.fn(async (filter: Row) => stored.find((row) => row.id === filter.id) ?? null),
    updateOne: jest.fn(async (_filter: Row, _update: Row) => ({ matchedCount: 1, modifiedCount: 1 })),
    deleteOne: jest.fn(async () => 1),
    deleteMany: jest.fn(async () => 1),
  }

  const chatCollection = {
    updateOne: jest.fn(async (_filter: unknown, update: Record<string, unknown>) => {
      chatRowWrites.push(update)
      return {}
    }),
  }

  const ctx: ChatOpsContext = {
    findById: jest.fn(async () => ({ id: CHAT_ID, participants: [] }) as unknown as ChatMetadata),
    readValidForUpdate: jest.fn(async () => null),
    update: jest.fn(async () => null),
    getCollection: jest.fn(async () => chatCollection as never),
    getMessagesCollection: jest.fn(async () => messagesCollection as never),
    generateId: () => '00000000-0000-4000-8000-000000000abc',
    getCurrentTimestamp: () => NOW,
  }

  return new ChatSearchReplaceOps(ctx, new ChatMessagesOps(ctx))
}

function msg(content: string, id = '00000000-0000-4000-8000-000000000001') {
  return { type: 'message', id, role: 'ASSISTANT', content, createdAt: NOW }
}

describe('replaceInMessages announces the transcript change', () => {
  it('bumps the counter and publishes when text was replaced', async () => {
    const ops = makeOps([msg('the orchard was quiet')])

    const replaced = await ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour')

    expect(replaced.spoken).toEqual({ messages: 1, occurrences: 1 })
    expect(replaced.staff).toEqual({ messages: 0, occurrences: 0 })
    expect(chatRowWrites).toEqual([{ $inc: { transcriptVersion: 1 } }])
    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })

  it('says nothing when no message matched', async () => {
    const ops = makeOps([msg('the orchard was quiet')])

    const replaced = await ops.replaceInMessages(CHAT_ID, 'conservatory', 'arbour')

    expect(replaced.spoken.messages + replaced.staff.messages).toBe(0)
    expect(chatRowWrites).toEqual([])
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})

async function collectionOf(ops: ChatSearchReplaceOps) {
  const collection = await (ops as unknown as { ctx: ChatOpsContext }).ctx.getMessagesCollection()
  return collection as unknown as { updateOne: jest.Mock }
}

async function writesOf(ops: ChatSearchReplaceOps, run: () => Promise<unknown>) {
  await run()
  return (await collectionOf(ops)).updateOne.mock.calls.map(([filter, update]) => [filter.id, update.$set])
}

describe('which rows a replace rewrites', () => {
  const STAFF_ID = '00000000-0000-4000-8000-000000000002'
  const TOOL_ID = '00000000-0000-4000-8000-000000000003'

  function rows() {
    return [
      msg('the orchard was quiet'),
      { ...msg('The orchard is open!', STAFF_ID), systemSender: 'host', opaqueContent: 'Location open: orchard' },
      { ...msg('{"tool":"doc_read","result":"orchard"}', TOOL_ID), role: 'TOOL' },
    ]
  }

  it('rewrites a staff line with its persona-free twin, and never a tool record', async () => {
    const ops = makeOps(rows())

    const writes = await writesOf(ops, () => ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour'))

    expect(writes).toEqual([
      ['00000000-0000-4000-8000-000000000001', { content: 'the arbour was quiet' }],
      [STAFF_ID, { content: 'The arbour is open!', opaqueContent: 'Location open: arbour' }],
    ])
  })

  it('reports each class apart and honours the classes it is given', async () => {
    const ops = makeOps(rows())

    const counts = await ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour', { classes: ['staff'] })

    expect(counts.spoken).toEqual({ messages: 0, occurrences: 0 })
    expect(counts.staff).toEqual({ messages: 1, occurrences: 2 })
  })

  it('matches by the options it is given', async () => {
    const ops = makeOps([msg('Orchard, orchards, orchard')])

    const counts = await ops.replaceInMessages(CHAT_ID, 'ORCHARD', 'arbour', {
      match: { caseSensitive: false, wholeWord: true },
    })

    expect(counts.spoken).toEqual({ messages: 1, occurrences: 2 })
  })

  it('counts with the same rule it writes by', async () => {
    const ops = makeOps(rows())
    expect(await ops.countMessagesWithText(CHAT_ID, 'orchard')).toBe(2)
    expect(await ops.countMessagesWithText(CHAT_ID, 'orchard', { classes: ['spoken'] })).toBe(1)
  })
})

describe('a message changed by another request while the replace runs (#976)', () => {
  const FIRST = '00000000-0000-4000-8000-000000000001'
  const SECOND = '00000000-0000-4000-8000-000000000002'
  const read = () => [msg('the orchard was quiet', FIRST), msg('an orchard, an orchard', SECOND)]

  it('has the term replaced in its new words', async () => {
    const ops = makeOps(read(), [msg('the orchard was loud', FIRST), read()[1]])
    let counts: unknown

    const writes = await writesOf(ops, async () => {
      counts = await ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour')
    })

    expect(writes).toEqual([
      [FIRST, { content: 'the arbour was loud' }],
      [SECOND, { content: 'an arbour, an arbour' }],
    ])
    expect(counts).toMatchObject({ spoken: { messages: 2, occurrences: 3 } })
  })

  it.each<[string, Row[]]>([
    ['no longer holds the term', [msg('the meadow was quiet', FIRST), read()[1]]],
    ['was deleted', [read()[1]]],
    ['no longer validates', [{ ...msg('the orchard', FIRST), role: 'NOBODY' }, read()[1]]],
  ])('is left alone and not counted when it %s', async (_what, stored) => {
    const ops = makeOps(read(), stored)
    let counts: unknown

    const writes = await writesOf(ops, async () => {
      counts = await ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour')
    })

    expect(writes).toEqual([[SECOND, { content: 'an arbour, an arbour' }]])
    expect(counts).toMatchObject({ spoken: { messages: 1, occurrences: 2 } })
  })

  it('announces the rows already written when a later write fails', async () => {
    const ops = makeOps(read())
    const { updateOne } = await collectionOf(ops)
    updateOne
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 })
      .mockRejectedValueOnce(new Error('disk full'))

    await expect(ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour')).rejects.toThrow('disk full')

    expect(publishRealtime).toHaveBeenCalledWith('chats', CHAT_ID)
  })
})

describe('a replace that fails partway says what it had written (#1078)', () => {
  const rows = () => [1, 2, 3].map((n) => msg('an orchard, an orchard', `00000000-0000-4000-8000-00000000000${n}`))
  const written = { matchedCount: 1, modifiedCount: 1 }
  const failureOf = (ops: ChatSearchReplaceOps) =>
    ops.replaceInMessages(CHAT_ID, 'orchard', 'arbour').then(() => null, (error: unknown) => error)

  it('carries the counts of the rows before the failed write, and the original error', async () => {
    const ops = makeOps(rows())
    const diskFull = new Error('disk full')
    const { updateOne } = await collectionOf(ops)
    updateOne.mockResolvedValueOnce(written).mockRejectedValueOnce(diskFull)

    const error = await failureOf(ops)

    expect(error).toBeInstanceOf(PartialMessageReplaceError)
    expect(error).toMatchObject({ message: 'disk full', cause: diskFull, messagesUpdated: 1 })
    expect((error as PartialMessageReplaceError).counts).toEqual({
      spoken: { messages: 1, occurrences: 2 },
      staff: { messages: 0, occurrences: 0 },
    })
    expect(updateOne).toHaveBeenCalledTimes(2)
  })

  it('throws the plain error and announces nothing when the first write fails', async () => {
    const ops = makeOps(rows())
    const diskFull = new Error('disk full')
    const { updateOne } = await collectionOf(ops)
    updateOne.mockRejectedValueOnce(diskFull)

    expect(await failureOf(ops)).toBe(diskFull)
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('reports the write that failed even when the announcement fails too', async () => {
    const ops = makeOps(rows())
    const { updateOne } = await collectionOf(ops)
    updateOne.mockResolvedValueOnce(written).mockRejectedValueOnce(new Error('disk full'))
    publishRealtime.mockImplementationOnce(() => { throw new Error('bus closed') })

    expect(await failureOf(ops)).toMatchObject({ message: 'disk full', messagesUpdated: 1 })
  })

  it('keeps the counts when only the announcement fails', async () => {
    const ops = makeOps(rows())
    publishRealtime.mockImplementationOnce(() => { throw new Error('bus closed') })

    expect(await failureOf(ops)).toMatchObject({ message: 'bus closed', messagesUpdated: 3 })
  })
})
