/**
 * Tests for the turn's history selection and the request's head.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { historyCutFor, type MessageWithParticipant } from '@/lib/chat/context/message-attribution'
import {
  buildLeadingSystemBlocks,
  historyContextMessages,
  packTurnHistory,
  seatHistory,
  turnHistoryRows,
  type HistoryCast,
} from '@/lib/chat/context/turn-history'
import { SUMMARY_CONTENT_PREFIX } from '@/lib/services/librarian-notifications/writer'
import type { Character, ChatParticipantBase } from '@/lib/schemas/types'

const timestamp = '2026-10-01T12:00:00.000Z'

const seat = (id: string, characterId: string, controlledBy: 'llm' | 'user'): ChatParticipantBase => ({
  id,
  type: 'CHARACTER',
  characterId,
  controlledBy,
  status: 'active',
  hasHistoryAccess: true,
  displayOrder: 0,
  createdAt: timestamp,
  updatedAt: timestamp,
} as unknown as ChatParticipantBase)

const friday = { id: 'char-friday', name: 'Friday' } as Character
const charlie = { id: 'char-charlie', name: 'Charlie' } as Character
const fridaySeat = seat('p-friday', friday.id, 'llm')
const charlieSeat = seat('p-charlie', charlie.id, 'user')

const ids = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']
const existingMessages = ids.map((id, i) => ({ role: i % 2 === 0 ? 'USER' : 'ASSISTANT', content: `line ${id}`, id }))

const cast: HistoryCast = {
  respondingParticipant: fridaySeat,
  allParticipants: [fridaySeat, charlieSeat],
  participantCharacters: new Map([[friday.id, friday], [charlie.id, charlie]]),
  historyCut: null,
  speakerNames: new Map([[fridaySeat.id, friday.name], [charlieSeat.id, charlie.name]]),
  messagesWithParticipants: existingMessages.map((m, i) => ({
    ...m,
    participantId: i % 2 === 0 ? charlieSeat.id : fridaySeat.id,
    createdAt: timestamp,
  })),
}

const base = {
  existingMessages,
  windowStart: 0,
  summaryAnchorIds: [] as string[],
}

const pack = { provider: 'OPENAI' as const, recentMessagesBudget: 100_000, totalLimit: 128_000, warnings: [] as string[] }

describe('turnHistoryRows', () => {
  it('keeps the whole history when nothing is summarised', () => {
    expect(turnHistoryRows(base).map(m => m.id)).toEqual(ids)
    expect(turnHistoryRows({ ...base, cast }).map(m => m.id)).toEqual(ids)
  })

  it('cuts a single-character history to the compression window', () => {
    expect(turnHistoryRows({ ...base, windowStart: 4 }).map(m => m.id)).toEqual(['m5', 'm6'])
  })

  // Bug 264: in a multi-character chat the compression window was computed
  // and then ignored, so the rows the summary covered rode verbatim beside it.
  it('cuts a multi-character history to the same window', () => {
    const rows = turnHistoryRows({ ...base, cast, windowStart: 4 })
    expect(rows.map(m => m.id)).toEqual(['m5', 'm6'])
    // Still attributed from the responder's seat.
    expect(rows.map(m => m.role)).toEqual(['user', 'assistant'])
    expect(rows[0].name).toBe('Charlie')
  })

  it('places the window by index when the rows carry no ids', () => {
    const noIds = existingMessages.map(({ id: _id, ...m }) => m)
    const anonymousCast = { ...cast, messagesWithParticipants: cast.messagesWithParticipants.map(({ id: _id, ...m }) => m) }
    const rows = turnHistoryRows({ ...base, existingMessages: noIds, cast: anonymousCast, windowStart: 4 })
    expect(rows.map(m => m.content)).toEqual(['line m5', 'line m6'])
  })

  it('drops rows the running summary absorbed', () => {
    expect(turnHistoryRows({ ...base, cast, summaryAnchorIds: ['m1', 'm2'] }).map(m => m.id))
      .toEqual(['m3', 'm4', 'm5', 'm6'])
  })
})

// A provider refuses a request that holds an empty assistant message, so one
// silent reply in a chat failed every later turn (refactor 5.1, S12.P39).
describe('turnHistoryRows and a reply with no words', () => {
  const said: Array<[string, string, string]> = [
    ['m1', 'USER', 'Is the lamp lit?'],
    ['m2', 'ASSISTANT', ''],
    ['m3', 'USER', ''],
    ['m4', 'ASSISTANT', 'It is.'],
    ['m5', 'USER', 'And the other?'],
    ['m6', 'ASSISTANT', ' \n '],
    ['m7', 'ASSISTANT', 'Not yet.'],
  ]
  const rows = said.map(([id, role, content]) => ({ id, role, content }))
  const silentCast: HistoryCast = {
    ...cast,
    messagesWithParticipants: rows.map(m => ({
      ...m,
      participantId: m.role === 'USER' ? charlieSeat.id : fridaySeat.id,
      createdAt: timestamp,
    })),
  }
  // The same rows as the other character reads them: her replies are its user messages.
  const otherSeat = seat('p-percival', 'char-percival', 'llm')
  const listening: HistoryCast = { ...silentCast, respondingParticipant: otherSeat }

  it.each([['one character', undefined], ['her own seat', silentCast], ['another seat', listening]])(
    'leaves it out, and keeps every other row in order: %s',
    (_what, seats) => {
      const input = { ...base, existingMessages: rows, cast: seats }
      // m3 is the operator's: its picture is hung on it.
      expect(turnHistoryRows(input).map(m => m.id)).toEqual(['m1', 'm3', 'm4', 'm5', 'm7'])
      // The window counts the rows as stored.
      expect(turnHistoryRows({ ...input, windowStart: 3 }).map(m => m.id)).toEqual(['m4', 'm5', 'm7'])
    },
  )
})

// #959: the help said an absent character sees a different history. Only the
// history cut and whispers narrow what a seat reads; presence does not.
describe('seatHistory and absence', () => {
  const at = (minute: number) => `2026-10-01T12:${String(minute).padStart(2, '0')}:00.000Z`
  const line = (id: string, minute: number, extra: Partial<MessageWithParticipant> = {}): MessageWithParticipant => ({
    id,
    role: 'USER',
    content: `line ${id}`,
    participantId: charlieSeat.id,
    createdAt: at(minute),
    ...extra,
  })
  const hostRow = (id: string, minute: number, toStatus: 'absent' | 'active') =>
    line(id, minute, { participantId: null, hostEvent: { participantId: fridaySeat.id, toStatus } })

  const messagesWithParticipants = [
    line('before-joining', 0),
    line('present', 11),
    hostRow('goes-absent', 12, 'absent'),
    line('said-while-away', 13),
    line('whisper-to-another', 14, { targetParticipantIds: ['p-somebody-else'] }),
    line('whisper-to-her', 15, { targetParticipantIds: [fridaySeat.id] }),
    hostRow('comes-back', 16, 'active'),
    line('after', 17),
  ]
  const readBy = (hasHistoryAccess: boolean) => {
    const respondingParticipant = { ...fridaySeat, hasHistoryAccess, createdAt: at(10) }
    return seatHistory({
      ...cast,
      respondingParticipant,
      messagesWithParticipants,
      historyCut: historyCutFor(respondingParticipant, messagesWithParticipants),
    }).map(m => m.id)
  }
  const sinceJoining = ['present', 'goes-absent', 'said-while-away', 'whisper-to-her', 'comes-back', 'after']

  it('gives a returning character what was said while it was absent, but not whispers to others', () => {
    expect(readBy(true)).toEqual(['before-joining', ...sinceJoining])
  })

  it('keeps the history cut at the joining, not at the return from absence', () => {
    expect(readBy(false)).toEqual(sinceJoining)
  })

  it('is what the help pages say', () => {
    const help = (page: string) => readFileSync(join(process.cwd(), 'help', page), 'utf8')
    expect(help('chat-settings-ai-services.md')).toContain('Setting a character to **Absent** does not change what they can read.')
    expect(help('chat-participants.md')).toContain('Being absent does not hide the conversation from them')
  })
})

describe('packTurnHistory', () => {
  it('sends every row when they fit', () => {
    const history = packTurnHistory(turnHistoryRows(base), { ...pack, remainingTokens: 100_000 })
    expect(history.truncated).toBe(false)
    expect(history.messages.map(m => m.id)).toEqual(ids)
  })

  it('packs newest-first into the smaller of what is left and the history budget', () => {
    const rows = turnHistoryRows(base)
    const history = packTurnHistory(rows, { ...pack, remainingTokens: 20 })
    expect(history.truncated).toBe(true)
    expect(history.messages.length).toBeLessThan(ids.length)
    // Always a suffix of the rows — what the scene note's reservation relies on.
    expect(history.messages.map(m => m.id)).toEqual(ids.slice(ids.length - history.messages.length))
  })
})

describe('buildLeadingSystemBlocks', () => {
  it('lays out the persona prompt then the identity reminder', () => {
    const blocks = buildLeadingSystemBlocks({ systemPrompt: 'You are Friday.', characterName: 'Friday', compressedHistoryBlock: null })
    expect(blocks.map(m => m.role)).toEqual(['system', 'system'])
    expect(blocks[0].content).toBe('You are Friday.')
    expect(blocks[1].content).toContain('## Identity Reminder')
  })

  it('adds the compressed summary as system block 3 only when in force', () => {
    const blocks = buildLeadingSystemBlocks({ systemPrompt: 'P', characterName: 'Friday', compressedHistoryBlock: 'SUMMARY' })
    expect(blocks.map(m => m.content)).toEqual(['P', expect.stringContaining('Identity Reminder'), 'SUMMARY'])
  })
})

describe('historyContextMessages', () => {
  const history = [
    { role: 'USER', content: `${SUMMARY_CONTENT_PREFIX} earlier`, id: 's1' },
    { role: 'USER', content: `${SUMMARY_CONTENT_PREFIX} later`, id: 's2' },
    { role: 'ASSISTANT', content: 'Indeed.', id: 'a1' },
  ]

  it('lowers roles and carries the source row id', () => {
    const messages = historyContextMessages(history)
    expect(messages.map(m => m.role)).toEqual(['user', 'user', 'assistant'])
    expect(messages[2].metadata).toEqual({ messageId: 'a1' })
  })

  it('puts the cache breakpoint on the first Librarian summary only', () => {
    expect(historyContextMessages(history).map(m => m.cacheControl)).toEqual([{ type: 'ephemeral' }, undefined, undefined])
  })
})
