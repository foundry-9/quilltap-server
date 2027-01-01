/**
 * What the next Courier delta hands over when lines came in while a turn was
 * waiting for its paste. Two real halves run here, over one in-memory
 * transcript: `dispatchCourierTransport` makes the bundle, and the route's
 * `resolve-external-turn` takes the pasted reply and writes the checkpoint.
 */

const mockCtx: { user: { id: string }; repos: unknown } = { user: { id: 'user-1' }, repos: null }
jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: (req: unknown, ctx: unknown, params: unknown) => Promise<unknown>) =>
    async (req: unknown, routeCtx: { params: Promise<unknown> }) => handler(req, mockCtx, await routeCtx.params),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerTurnMemoryExtraction: jest.fn(),
  triggerChatDangerClassification: jest.fn(),
  triggerContextSummaryCheck: jest.fn(),
  triggerConversationRender: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => ({})) }))
jest.mock('@/lib/services/chat-message', () => ({
  runSwipeRegeneration: jest.fn(),
  streamSwipeRegeneration: jest.fn(),
}))

import { POST } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import { dispatchCourierTransport } from '@/lib/services/chat-message/courier-transport.service'
import { MessageEventSchema, type MessageEvent } from '@/lib/schemas/types'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

const at = (second: number) => `2026-05-01T00:00:${String(second).padStart(2, '0')}.000Z`
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

const CHAT = id(1)
const SEATS = {
  Wren: { seat: id(80), character: id(90) },
  Hollis: { seat: id(81), character: id(91) },
} as const
type Name = keyof typeof SEATS
const PERSON = id(82)

let rows: MessageEvent[]
let chat: { courierCheckpoints: Record<string, unknown> | null; [key: string]: unknown }
let fake: FakeRepositories
/** Runs once, just before a bundle's transcript is read. */
let beforeRead: (() => void) | null
/** The transcript cannot be read. */
let unreadable: boolean

const stored = () => [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt))

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(at(0)) })
  beforeRead = null
  unreadable = false
  rows = []
  chat = {
    id: CHAT,
    participants: [
      ...Object.values(SEATS).map(({ seat, character }) => ({ id: seat, characterId: character, hasHistoryAccess: true, createdAt: at(0) })),
      { id: PERSON, characterId: null, hasHistoryAccess: true, createdAt: at(0) },
    ],
    summaryAnchorMessageIds: [],
    courierCheckpoints: null,
  }
  fake = useFakeRepositories({
    chats: {
      findById: (async () => ({ ...chat })) as never,
      findMessage: (async (_chatId: string, messageId: string) => rows.find((row) => row.id === messageId) ?? null) as never,
      readEveryEvent: (async () => {
        beforeRead?.()
        beforeRead = null
        if (unreadable) throw new Error('disk I/O error')
        return { rows: stored(), skipped: [] }
      }) as never,
      addMessage: (async (_chatId: string, row: MessageEvent) => { rows.push(MessageEventSchema.parse(row)); return row }) as never,
      updateMessage: (async (_chatId: string, messageId: string, patch: object) => {
        rows = rows.map((row) => (row.id === messageId ? { ...row, ...patch } : row))
        return rows.find((row) => row.id === messageId)
      }) as never,
      update: (async (_chatId: string, patch: object) => { chat = { ...chat, ...patch }; return chat }) as never,
    },
    characters: { findById: async () => null, findByIdRaw: async () => null, findByIds: async () => [] },
    connections: { findDefault: async () => null },
    disguiseTimeline: { findByChatId: async () => [] },
  })
  mockCtx.repos = fake.container
})

afterEach(() => {
  jest.useRealTimers()
})

const clock = (second: number) => jest.setSystemTime(new Date(at(second)))

/** The person posts a line. */
function post(second: number, content: string, more: Partial<MessageEvent> = {}): string {
  clock(second)
  const row = MessageEventSchema.parse({
    id: id(second), type: 'message', role: 'USER', participantId: PERSON, content, createdAt: at(second), attachments: [], ...more,
  })
  rows.push(row)
  return row.id
}

/** A turn is asked of `name`; the parked row that waits for the paste. */
async function park(second: number, name: Name): Promise<MessageEvent> {
  clock(second)
  await dispatchCourierTransport({
    repos: fake.container,
    chatId: CHAT,
    chat: chat as never,
    character: { id: SEATS[name].character, name } as never,
    characterParticipant: { id: SEATS[name].seat },
    userParticipantId: PERSON,
    isMultiCharacter: true,
    participantCharacters: new Map(),
    resolvedIdentity: { name: 'Marlow', description: '', characterId: null },
    formattedMessages: [{ role: 'system', content: `You are ${name}.` }],
    delivery: { informContent: null, informRowIds: [], mailAlertsOwed: null },
    streaming: { effectiveProfile: { provider: 'CUSTOM', modelName: 'm', courierDeltaMode: true } } as never,
    controller: { enqueue: jest.fn() } as never,
    encoder: new TextEncoder(),
  })
  return rows[rows.length - 1]
}

/** The person pastes the reply the outside app gave to a parked row. */
async function paste(second: number, parked: MessageEvent, replyContent: string): Promise<void> {
  clock(second)
  const response = await POST(
    new Request(`http://localhost/api/v1/chats/${CHAT}/messages/${parked.id}?action=resolve-external-turn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ replyContent }),
    }),
    { params: Promise.resolve({ id: CHAT, messageId: parked.id }) } as never,
  )
  expect(response.status).toBe(200)
}

const bundle = (parked: MessageEvent) => parked.pendingExternalPrompt ?? ''
const times = (text: string, part: string) => text.split(part).length - 1

describe('lines that come in while a Courier turn waits', () => {
  it("puts a line posted while the turn waited in that seat's next delta, once", async () => {
    post(1, 'The lamp is lit.')
    const first = await park(2, 'Wren')
    post(3, 'Somebody knocks.')
    await paste(4, first, 'I turn to the door.')
    post(5, 'It is the postman.')

    const delta = bundle(await park(6, 'Wren'))
    expect(times(delta, 'Somebody knocks.')).toBe(1)
    expect(times(delta, 'It is the postman.')).toBe(1)
    expect(delta).not.toContain('The lamp is lit.')
    expect(delta).not.toContain('I turn to the door.')
  })

  it.each([
    ['in the order they were asked', ['Hollis', 'Wren']],
    ['the other way round', ['Wren', 'Hollis']],
  ] as const)('shows two seats parked together each the other line once, pasted %s', async (_label, order) => {
    post(1, 'Who has the key?')
    const parked = { Hollis: await park(2, 'Hollis'), Wren: await park(3, 'Wren') }
    const lines = { Hollis: 'Not I, says Hollis.', Wren: 'Wren holds it up.' }
    await paste(4, parked[order[0]], lines[order[0]])
    await paste(5, parked[order[1]], lines[order[1]])

    const second = { Hollis: await park(6, 'Hollis'), Wren: await park(7, 'Wren') }
    expect(times(bundle(second.Hollis), lines.Wren)).toBe(1)
    expect(times(bundle(second.Wren), lines.Hollis)).toBe(1)
    // Neither is told its own line again.
    expect(bundle(second.Hollis)).not.toContain(lines.Hollis)
    expect(bundle(second.Wren)).not.toContain(lines.Wren)

    // And not a second time in the bundle after that.
    await paste(8, second.Hollis, 'Hollis nods.')
    await paste(9, second.Wren, 'Wren bows.')
    expect(bundle(await park(10, 'Hollis'))).not.toContain(lines.Wren)
    expect(bundle(await park(11, 'Wren'))).not.toContain(lines.Hollis)
  })

  it('leaves out a turn that still has no reply, keeps the lines after it, and hands the reply over when it comes', async () => {
    await paste(2, await park(1, 'Wren'), 'Wren hums.')
    const waiting = await park(3, 'Hollis')
    post(4, 'Rain begins.')

    const second = await park(5, 'Wren')
    expect(bundle(second)).toContain('Rain begins.')
    expect(bundle(second)).not.toContain(at(3))
    await paste(6, second, 'Wren shuts the window.')
    await paste(8, await park(7, 'Wren'), 'Wren sits.')

    await paste(9, waiting, 'Hollis wakes.')
    expect(times(bundle(await park(10, 'Wren')), 'Hollis wakes.')).toBe(1)
  })

  it('hands over the newest version of a reply that was pasted late and then regenerated', async () => {
    const waiting = await park(1, 'Hollis')
    await paste(3, await park(2, 'Wren'), 'Wren hums.')
    await paste(4, waiting, 'Hollis wakes.')
    // As regenerate-swipe files it: a new row with the date of the old one.
    const group = `swipe-${waiting.id}`
    rows = rows.map((row) => (row.id === waiting.id ? { ...row, swipeGroupId: group, swipeIndex: 0 } : row))
    rows.push({ ...rows.find((row) => row.id === waiting.id)!, id: id(50), content: 'Hollis sleeps on.', swipeIndex: 1 })

    const delta = bundle(await park(5, 'Wren'))
    expect(times(delta, 'Hollis sleeps on.')).toBe(1)
    expect(delta).not.toContain('Hollis wakes.')
  })

  it('does not go back when an older bundle of the same seat is pasted last', async () => {
    const older = await park(1, 'Wren')
    post(2, 'A bell rings.')
    const newer = await park(3, 'Wren')
    await paste(4, newer, 'Wren looks up.')
    await paste(5, older, 'Wren looks down.')

    const delta = bundle(await park(6, 'Wren'))
    expect(delta).toContain('Nothing new')
  })

  it('leaves a line for the next delta when it lands while this one is being made', async () => {
    await paste(2, await park(1, 'Wren'), 'Wren hums.')
    beforeRead = () => { post(4, 'A late word.') }

    const second = await park(3, 'Wren')
    expect(second.createdAt).toBe(at(3))
    expect(bundle(second)).not.toContain('A late word.')
    await paste(5, second, 'Wren hums again.')
    expect(times(bundle(await park(6, 'Wren')), 'A late word.')).toBe(1)
  })

  it('makes no bundle when the transcript cannot be read', async () => {
    unreadable = true
    await expect(park(1, 'Wren')).rejects.toThrow('disk I/O error')
    expect(rows).toEqual([])
  })
})

describe('what is stored', () => {
  it('records the waiting turns of other seats on the placeholder, and the checkpoint from it', async () => {
    const hollis = await park(1, 'Hollis')
    expect(hollis.pendingExternalDelivery).toBeNull()
    const wren = await park(2, 'Wren')
    expect(wren.pendingExternalDelivery).toEqual({ informRowIds: [], mailAlertsOwed: null, stillParked: [hollis.id] })

    await paste(3, wren, 'Wren hums.')
    expect(chat.courierCheckpoints).toEqual({
      [SEATS.Wren.character]: { lastResolvedMessageId: wren.id, renderedAt: at(2), stillParked: [hollis.id] },
    })
  })

  it('reads a checkpoint an older version wrote, which has only resolvedAt, as before', async () => {
    post(1, 'Before the paste.')
    post(3, 'After the paste.')
    chat.courierCheckpoints = { [SEATS.Wren.character]: { lastResolvedMessageId: id(70), resolvedAt: at(2) } }

    const delta = bundle(await park(4, 'Wren'))
    expect(delta).toContain('# Continuing the conversation')
    expect(delta).not.toContain('Before the paste.')
    expect(times(delta, 'After the paste.')).toBe(1)
  })

  it('takes the paste of a turn that an older version parked', async () => {
    const parked = await park(1, 'Wren')
    rows = rows.map(({ pendingExternalDelivery: _gone, ...row }) => row as MessageEvent)
    await paste(2, parked, 'Wren hums.')
    expect(chat.courierCheckpoints).toEqual({
      [SEATS.Wren.character]: { lastResolvedMessageId: parked.id, renderedAt: at(1), stillParked: [] },
    })
  })
})

it('parks nothing when the name of the seat cannot be read (S1.P8)', async () => {
  fake.failReads('disguiseTimeline', 'findByChatId')
  await expect(park(1, 'Wren')).rejects.toMatchObject({ code: 'READ_FAILED' })
  expect(rows).toEqual([])
  fake.mocks.disguiseTimeline.findByChatId.mockResolvedValue([])
  await park(2, 'Wren')
  expect(rows).toHaveLength(1)
})
