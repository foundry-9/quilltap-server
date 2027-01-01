/**
 * applyChatContinuation — the left-behind notice (bug 171).
 *
 * "Continue Elsewhere" replays the source chat's carryover into the new chat
 * but drops the lines of anyone not seated there, while keeping everyone
 * else's lines *to* them. Without a notice the cast reads the missing person
 * as present and silent. The continuation now names them through the Host's
 * off-scene announcement with `reason: 'left-behind'`.
 *
 * The persona half (bug 172): the operator's unseated persona stays "in the
 * room" in a Salon chat (it voices the USER messages) and is not named, but in
 * an autonomous room it is as absent as anyone.
 */

// Use the global `jest` (not @jest/globals) so jest.mock(...) calls are
// hoisted above the ES module imports by the SWC transform.

import { resolveOperatorFloor } from '@/lib/services/chat-message/participant-resolver.service'
import { applyChatContinuation } from '@/lib/chat/apply-chat-continuation'
import { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger'
import { filterMessagesByHistoryAccess, historyCutFor, lateJoinCutFor } from '@/lib/chat/context/message-attribution'
import { withoutSummaryPastCut } from '@/lib/chat/context/running-summary'
import { isEstablishedFact } from '@/lib/chat/established-fact'
import {
  postHostContinuationFromAnnouncement,
  postHostContinuationToAnnouncement,
  postHostOffSceneCharactersAnnouncement,
} from '@/lib/services/host-notifications/writer'
import { useFakeRepositories } from '../../../helpers/fake-repositories'
import { insertTranscriptOver } from '../../../helpers/insert-transcript'

// Nobody here wears a disguise; the container this suite hands in is not the one the ledger is read from.
jest.mock('@/lib/disguises/ledger-loader', () => ({
  loadDisguiseLedger: async () => jest.requireActual<typeof import('@/lib/disguises/ledger')>('@/lib/disguises/ledger').EMPTY_DISGUISE_LEDGER,
}))

jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostContinuationFromAnnouncement: jest.fn(),
  postHostContinuationToAnnouncement: jest.fn(),
  postHostOffSceneCharactersAnnouncement: jest.fn(),
}))

const mockedFrom = postHostContinuationFromAnnouncement as jest.Mock
const mockedTo = postHostContinuationToAnnouncement as jest.Mock
const mockedOffScene = postHostOffSceneCharactersAnnouncement as jest.Mock

const seat = (id: string, characterId: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'CHARACTER',
  characterId,
  controlledBy: 'llm',
  status: 'active',
  isActive: true,
  displayOrder: 0,
  ...extra,
})

const characters: Record<string, { id: string; name: string; identity?: string }> = {
  'char-charlie': { id: 'char-charlie', name: 'Charlie', identity: 'The proprietor.' },
  'char-friday': { id: 'char-friday', name: 'Friday' },
  'char-amy': { id: 'char-amy', name: 'Amy' },
  'char-ariel': { id: 'char-ariel', name: 'Ariel' },
}

function buildRepos(opts: {
  sourceParticipants: unknown[]
  newParticipants: unknown[]
  newChatType: 'salon' | 'autonomous'
  userControlled?: string[]
}) {
  const sourceChat = { id: 'src', title: 'The Cottage', participants: opts.sourceParticipants }
  const newChat = {
    id: 'new',
    title: 'The Sunroom',
    chatType: opts.newChatType,
    participants: opts.newParticipants,
  }
  // The room of the old chat is read through the factory.
  useFakeRepositories({ characters: { findByIds: async (ids) => ids.flatMap((id) => characters[id] ?? []) as never } })
  return {
    chats: {
      findById: jest.fn(async (id: string) => (id === 'src' ? sourceChat : id === 'new' ? newChat : null)),
      getMessages: jest.fn(async () => [
        { type: 'message', id: 'm1', role: 'ASSISTANT', participantId: 'src-charlie', content: 'I will think on it.' },
        { type: 'message', id: 'm2', role: 'ASSISTANT', participantId: 'src-friday', content: 'Charlie, answer her.' },
      ]),
      // The rows here are only sketched.
      insertTranscript: insertTranscriptOver(undefined, { validate: false }),
      update: jest.fn(),
    },
    characters: {
      findById: jest.fn(async (id: string) => characters[id] ?? null),
      findUserControlled: jest.fn(async () => (opts.userControlled ?? []).map((id) => characters[id])),
    },
    users: {
      findById: jest.fn(async () => ({ id: 'user', name: 'Charles Sebold' })),
    },
  }
}

describe('applyChatContinuation — left-behind notice', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockedFrom.mockResolvedValue({ id: 'from' })
    mockedTo.mockResolvedValue({ id: 'to' })
    mockedOffScene.mockResolvedValue({ id: 'offscene' })
  })

  it('names a character who was seated in the source chat but not brought along', async () => {
    const repos = buildRepos({
      sourceParticipants: [seat('src-charlie', 'char-charlie'), seat('src-friday', 'char-friday')],
      newParticipants: [seat('new-friday', 'char-friday')],
      newChatType: 'salon',
    })

    const result = await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    expect(mockedOffScene).toHaveBeenCalledTimes(1)
    const call = mockedOffScene.mock.calls[0][0]
    expect(call.chatId).toBe('new')
    expect(call.reason).toBe('left-behind')
    expect(call.characters.map((c: { outward: { name: string } }) => c.outward.name)).toEqual(['Charlie'])
    expect(result.leftBehindCharacterIds).toEqual(['char-charlie'])
    // Charlie's own line is dropped; Friday's line to him is kept.
    expect(repos.chats.insertTranscript.mock.calls.map(([, rows]) => rows.length)).toEqual([1])
  })

  it('posts the notice after the carryover, so it is the last word before the new scene', async () => {
    const repos = buildRepos({
      sourceParticipants: [seat('src-charlie', 'char-charlie'), seat('src-friday', 'char-friday')],
      newParticipants: [seat('new-friday', 'char-friday')],
      newChatType: 'salon',
    })

    await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    const replayOrder = repos.chats.insertTranscript.mock.invocationCallOrder[0]
    const noticeOrder = mockedOffScene.mock.invocationCallOrder[0]
    expect(noticeOrder).toBeGreaterThan(replayOrder)
  })

  it('posts nothing when everyone came along', async () => {
    const repos = buildRepos({
      sourceParticipants: [seat('src-friday', 'char-friday')],
      newParticipants: [seat('new-friday', 'char-friday'), seat('new-amy', 'char-amy')],
      newChatType: 'salon',
    })

    const result = await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    expect(mockedOffScene).not.toHaveBeenCalled()
    expect(result.leftBehindCharacterIds).toEqual([])
  })

  it('does not name a participant already removed from the source chat', async () => {
    const repos = buildRepos({
      sourceParticipants: [seat('src-ariel', 'char-ariel', { status: 'removed' }), seat('src-friday', 'char-friday')],
      newParticipants: [seat('new-friday', 'char-friday')],
      newChatType: 'salon',
    })

    await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    expect(mockedOffScene).not.toHaveBeenCalled()
  })

  it('does not name the unseated persona in a Salon chat, where it voices the operator', async () => {
    const repos = buildRepos({
      sourceParticipants: [
        seat('src-charlie', 'char-charlie', { controlledBy: 'user' }),
        seat('src-friday', 'char-friday'),
      ],
      newParticipants: [seat('new-friday', 'char-friday')],
      newChatType: 'salon',
      userControlled: ['char-charlie'],
    })

    await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    expect(mockedOffScene).not.toHaveBeenCalled()
  })

  it('names the unseated persona when the continuation is an autonomous room (bug 172)', async () => {
    const repos = buildRepos({
      sourceParticipants: [
        seat('src-charlie', 'char-charlie', { controlledBy: 'user' }),
        seat('src-friday', 'char-friday'),
      ],
      newParticipants: [seat('new-friday', 'char-friday')],
      newChatType: 'autonomous',
      userControlled: ['char-charlie'],
    })

    const result = await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    expect(mockedOffScene).toHaveBeenCalledTimes(1)
    expect(mockedOffScene.mock.calls[0][0].characters.map((c: { id: string }) => c.id)).toEqual(['char-charlie'])
    expect(result.leftBehindCharacterIds).toEqual(['char-charlie'])
  })

  it('skips a character whose vault cannot be read without failing the continuation', async () => {
    const repos = buildRepos({
      sourceParticipants: [
        seat('src-charlie', 'char-charlie'),
        seat('src-ariel', 'char-ariel'),
        seat('src-friday', 'char-friday'),
      ],
      newParticipants: [seat('new-friday', 'char-friday')],
      newChatType: 'autonomous',
    })
    repos.characters.findById.mockImplementation(async (id: string) => {
      if (id === 'char-ariel') throw new Error('vault unavailable')
      return characters[id] ?? null
    })

    const result = await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    expect(mockedOffScene.mock.calls[0][0].characters.map((c: { id: string }) => c.id)).toEqual(['char-charlie'])
    expect(result.postedSourceTailBubble).toBe(true)
  })
})

describe('applyChatContinuation — the source chat\'s user-character introduction (#690)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockedFrom.mockResolvedValue({ id: 'from' })
    mockedTo.mockResolvedValue({ id: 'to' })
    mockedOffScene.mockResolvedValue({ id: 'offscene' })
  })

  it('keeps the row as history but drops its seat marker, so the new chat still introduces the seat', async () => {
    const repos = buildRepos({
      sourceParticipants: [seat('src-amy', 'char-amy'), seat('src-ariel', 'char-ariel', { controlledBy: 'user' })],
      newParticipants: [seat('new-amy', 'char-amy'), seat('new-ariel', 'char-ariel', { controlledBy: 'user' })],
      newChatType: 'salon',
    })
    repos.chats.getMessages.mockResolvedValue([
      {
        type: 'message', id: 'm-intro', role: 'ASSISTANT', participantId: null, content: 'Allow me to present Ariel.',
        systemSender: 'host', systemKind: 'user-character', hostEvent: { participantId: 'src-ariel' },
      },
      {
        type: 'message', id: 'm-add', role: 'ASSISTANT', participantId: null, content: 'Amy joins.',
        systemSender: 'host', systemKind: 'add', hostEvent: { participantId: 'src-amy', toStatus: 'active' },
      },
    ] as never)

    await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    const written = repos.chats.insertTranscript.mock.calls.flatMap(([, rows]) => rows as unknown as Array<Record<string, unknown>>)
    const intro = written.find((m) => m.systemKind === 'user-character')
    const add = written.find((m) => m.systemKind === 'add')
    expect(intro).toBeDefined()
    expect(intro?.hostEvent).toBeNull()
    // Presence events still remap to the new seat.
    expect(add?.hostEvent).toEqual({ participantId: 'new-amy', toStatus: 'active' })
  })
})

describe('applyChatContinuation — who plays whom', () => {
  async function go(source: Record<string, unknown>, fresh: Record<string, unknown>) {
    const stored = { id: 'new', title: 'The Sunroom', impersonatingParticipantIds: [], ...fresh } as any
    const repos = {
      ...buildRepos({ sourceParticipants: [], newParticipants: [], newChatType: 'salon' }),
      disguiseTimeline: { findByChatId: async () => [] },
    }
    repos.chats.findById = jest.fn(async (id: string) => (id === 'src' ? { id: 'src', title: 'The Cottage', ...source } : stored)) as never
    repos.chats.update = jest.fn(async (_id: string, changes: object) => Object.assign(stored, changes))
    await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })
    return stored
  }

  it('leaves a taken-over seat to the model in an autonomous room', async () => {
    const stored = await go(
      {
        participants: [seat('s1', 'char-charlie', { controlledBy: 'user' }), seat('s2', 'char-friday'), seat('s3', 'char-amy')],
        impersonatingParticipantIds: ['s1', 's2'],
        activeTypingParticipantId: 's2',
      },
      { chatType: 'autonomous', participants: [seat('n1', 'char-charlie'), seat('n2', 'char-friday'), seat('n3', 'char-amy')] },
    )
    for (const id of ['n1', 'n2', 'n3']) expect(resolveOperatorFloor(stored, id)).toBeNull()
    expect(stored.activeTypingParticipantId ?? null).toBeNull()
  })

  it('follows the new chat’s seats when the roles were changed in the dialog', async () => {
    const stored = await go(
      {
        participants: [seat('s1', 'char-charlie', { controlledBy: 'user' }), seat('s2', 'char-friday')],
        impersonatingParticipantIds: ['s1'],
        activeTypingParticipantId: 's1',
      },
      { chatType: 'salon', participants: [seat('n1', 'char-charlie'), seat('n2', 'char-friday', { controlledBy: 'user' })] },
    )
    expect(resolveOperatorFloor(stored)).toBeNull()
    expect(stored.activeTypingParticipantId ?? null).toBeNull()
  })

  it('keeps the voice you were writing in, when you still play it', async () => {
    const stored = await go(
      { participants: [seat('s1', 'char-charlie', { controlledBy: 'user' }), seat('s2', 'char-friday')], activeTypingParticipantId: 's1' },
      { chatType: 'salon', participants: [seat('n1', 'char-charlie', { controlledBy: 'user' }), seat('n2', 'char-friday')] },
    )
    expect(stored.activeTypingParticipantId).toBe('n1')
  })
})

describe('applyChatContinuation — a seat without the history (#1025)', () => {
  const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, '0')}:00.000Z`
  const line = (minute: number, content: string, extra: Record<string, unknown> = {}) => ({
    type: 'message', id: `m${minute}`, role: 'ASSISTANT', participantId: 'src-amy', content, createdAt: at(minute), ...extra,
  })
  const summary = (minute: number, content = 'SUMMARY') =>
    line(minute, content, { participantId: null, systemSender: 'librarian', systemKind: 'summary' })
  const presence = (minute: number, seatId: string, toStatus: 'active' | 'removed') =>
    line(minute, `${seatId} ${toStatus}`, {
      participantId: null, systemSender: 'host', systemKind: toStatus === 'removed' ? 'remove' : 'add',
      hostEvent: { participantId: seatId, toStatus },
    })
  const amy = (extra: Record<string, unknown> = {}) => seat('src-amy', 'char-amy', { createdAt: at(0), hasHistoryAccess: false, ...extra })
  const ariel = (minute: number, extra: Record<string, unknown> = {}) =>
    seat('src-ariel', 'char-ariel', { createdAt: at(minute), hasHistoryAccess: false, ...extra })

  type Row = Record<string, any>

  beforeEach(() => {
    jest.clearAllMocks()
    mockedTo.mockResolvedValue({ id: 'to' })
    mockedOffScene.mockResolvedValue({ id: 'offscene' })
  })

  /** Continue a chat into one whose rows and seats are really kept. */
  async function carry(sourceParticipants: unknown[], sourceRows: Row[], opts: {
    source?: Record<string, unknown>
    cast?: string[]
    beforeSeatWrite?: () => void
  } = {}) {
    const castAt = new Date().toISOString()
    const stored: Row = {
      id: 'new', title: 'The Sunroom', chatType: 'salon',
      participants: (opts.cast ?? ['amy', 'ariel']).map((name) =>
        seat(`new-${name}`, `char-${name}`, { createdAt: castAt, hasHistoryAccess: false })),
    }
    const rows: Row[] = []
    mockedFrom.mockImplementation(async () => {
      const bubble = line(0, 'LINK', {
        id: 'from', participantId: null, systemSender: 'host', systemKind: 'continuation-from', createdAt: new Date().toISOString(),
      })
      rows.push(bubble)
      return bubble
    })
    const repos = {
      ...buildRepos({ sourceParticipants, newParticipants: [], newChatType: 'salon' }),
      disguiseTimeline: { findByChatId: async () => [] },
    }
    repos.chats.findById = jest.fn(async (id: string) =>
      (id === 'src' ? { id: 'src', title: 'The Cottage', participants: sourceParticipants, ...opts.source } : { ...stored })) as never
    repos.chats.getMessages = jest.fn(async () => sourceRows) as never
    repos.chats.insertTranscript = insertTranscriptOver((_id, row) => rows.push(row), { validate: false })
    repos.chats.update = jest.fn(async (_id: string, changes: Row) => {
      if (changes.participants) opts.beforeSeatWrite?.()
      return Object.assign(stored, changes)
    }) as never
    const result = await applyChatContinuation({ newChatId: 'new', sourceChatId: 'src', sourceLedger: EMPTY_DISGUISE_LEDGER, userId: 'user', repos: repos as any })

    const seatOf = (name: string) => stored.participants.find((p: Row) => p.id === `new-${name}`)
    /** What the seat is given of the new chat, by the functions a turn uses. */
    const reads = (name: string): string[] => {
      const cut = historyCutFor(seatOf(name), rows)
      const { rows: kept } = withoutSummaryPastCut(rows as Array<{ content: string }>, cut, [], { chatId: 'new', via: 'test' })
      return filterMessagesByHistoryAccess(
        kept.map((row: Row) => ({ content: row.content, createdAt: row.createdAt, isEstablishedFact: isEstablishedFact(row) })),
        cut,
      ).map((row) => row.content).filter((content) => content !== 'LINK')
    }
    return { result, rows, reads, seatOf, castAt, stored }
  }

  it('keeps the summary and the earlier lines from a seat that joined after the summary', async () => {
    const { reads, seatOf, castAt } = await carry(
      [amy(), ariel(4)],
      [line(1, 'OLD'), summary(2), line(3, 'BEFORE'), presence(4, 'src-ariel', 'active'), line(5, 'AFTER')],
      { source: { summaryAnchorMessageIds: ['m1'] } },
    )
    expect(reads('ariel')).toEqual(['src-ariel active', 'AFTER'])
    expect(reads('amy')).toEqual(['SUMMARY', 'BEFORE', 'src-ariel active', 'AFTER'])
    expect(seatOf('amy').createdAt).toBe(castAt)
  })

  it('keeps from it a summary written after it joined that covers earlier events', async () => {
    const { reads } = await carry(
      [amy(), ariel(2)],
      [line(1, 'OLD'), line(3, 'HEARD'), summary(4), line(5, 'AFTER')],
      { source: { summaryAnchorMessageIds: ['m1', 'm3'] } },
    )
    expect(reads('ariel')).toEqual(['AFTER'])
    expect(reads('amy')).toEqual(['SUMMARY', 'AFTER'])
  })

  it('gives it the whole carryover when nothing copied is from before it joined', async () => {
    const { reads, seatOf, castAt } = await carry(
      [amy(), ariel(2)],
      [line(1, 'OLD'), line(3, 'HEARD'), summary(4), line(5, 'AFTER')],
      { source: { summaryAnchorMessageIds: ['m3'] } },
    )
    expect(reads('ariel')).toEqual(['SUMMARY', 'AFTER'])
    expect(seatOf('ariel').createdAt).toBe(castAt)
  })

  it('cuts a transcript with no summary, and still tells the seat every established fact', async () => {
    const { reads } = await carry(
      [amy(), ariel(3)],
      [line(1, 'BEFORE'), line(2, 'FACT', { isEstablishedFact: true }), line(4, 'AFTER')],
    )
    expect(reads('ariel')).toEqual(['FACT', 'AFTER'])
    expect(reads('amy')).toEqual(['BEFORE', 'FACT', 'AFTER'])
  })

  it('begins at the return for a seat that was removed and came back', async () => {
    const { reads } = await carry(
      [amy(), ariel(0)],
      [line(1, 'FIRST STAY'), presence(2, 'src-ariel', 'removed'), line(3, 'AWAY'), presence(4, 'src-ariel', 'active'), line(5, 'SINCE')],
    )
    expect(reads('ariel')).toEqual(['src-ariel active', 'SINCE'])
  })

  it('leaves the whole carryover to a seat that had the history, its own absence included', async () => {
    const { reads, seatOf, castAt } = await carry(
      [amy(), ariel(2, { hasHistoryAccess: true })],
      [line(1, 'BEFORE'), presence(3, 'src-ariel', 'removed'), line(4, 'AWAY'), presence(5, 'src-ariel', 'active'), line(6, 'SINCE')],
    )
    expect(reads('ariel')).toEqual(['BEFORE', 'src-ariel removed', 'AWAY', 'src-ariel active', 'SINCE'])
    expect(seatOf('ariel').createdAt).toBe(castAt)
  })

  it('leaves the whole carryover to a newcomer, and to a removed character cast anew', async () => {
    const { reads, rows } = await carry(
      [amy(), ariel(2, { status: 'removed' })],
      [line(1, 'BEFORE'), presence(3, 'src-ariel', 'removed'), line(4, 'AFTER')],
      { cast: ['amy', 'ariel', 'friday'] },
    )
    const all = ['BEFORE', 'src-ariel removed', 'AFTER']
    expect(reads('friday')).toEqual(all)
    expect(reads('ariel')).toEqual(all)
    // The old farewell is history: nothing here says the new seat has left.
    expect(rows.find((row) => row.content === 'src-ariel removed')?.hostEvent).toBeNull()
  })

  it('gives nothing of the carryover to a seat that may read none of it, but what comes after', async () => {
    const { reads, rows, seatOf } = await carry([amy(), ariel(5)], [line(1, 'BEFORE'), line(2, 'STILL BEFORE')])
    expect(reads('ariel')).toEqual([])
    expect(Date.parse(seatOf('ariel').createdAt)).toBeGreaterThan(Date.parse(rows.at(-1)?.createdAt))
    expect(Date.parse(seatOf('ariel').createdAt)).toBeLessThanOrEqual(Date.now())
  })

  it('does not take the seats of an imported transcript for late joiners', async () => {
    const { reads } = await carry(
      [amy({ createdAt: at(30) }), ariel(30), seat('src-friday', 'char-friday', { createdAt: at(40), hasHistoryAccess: false })],
      [line(1, 'IMPORTED'), line(2, 'TOO'), line(41, 'SINCE')],
      { cast: ['amy', 'ariel', 'friday'] },
    )
    expect(reads('ariel')).toEqual(['IMPORTED', 'TOO', 'SINCE'])
    // One added after the import is a late joiner like any other.
    expect(reads('friday')).toEqual(['SINCE'])
  })

  it('holds through a second continuation, with a cast of late joiners only', async () => {
    const chat = await carry(
      [amy(), ariel(2), seat('src-friday', 'char-friday', { createdAt: at(2), hasHistoryAccess: false })],
      [line(1, 'BEFORE', { participantId: null, role: 'USER' }), line(3, 'AFTER', { participantId: 'src-ariel' })],
      { cast: ['ariel', 'friday'] },
    )
    expect(chat.reads('ariel')).toEqual(['AFTER'])
    for (const participant of chat.stored.participants) {
      expect(lateJoinCutFor(chat.stored as never, participant, chat.rows)).toBe(participant.createdAt)
    }
  })

  it('dates every copy after the one before it, and after the link', async () => {
    const { rows } = await carry([amy()], Array.from({ length: 40 }, (_, i) => line(i + 1, `L${i}`)), { cast: ['amy'] })
    const dates = rows.map((row) => Date.parse(row.createdAt))
    expect(dates).toHaveLength(41)
    dates.slice(1).forEach((date, i) => expect(date).toBeGreaterThan(dates[i]))
    expect(dates.at(-1)).toBeLessThan(Date.now())
  })

  it('completes the continuation when the seats cannot be written', async () => {
    const { result } = await carry([amy(), ariel(2)], [line(1, 'BEFORE'), line(3, 'AFTER')], {
      beforeSeatWrite: () => { throw new Error('disk full') },
    })
    expect(result).toMatchObject({ replayedMessageCount: 2, postedSourceTailBubble: true })
  })
})
