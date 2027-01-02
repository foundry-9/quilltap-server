/**
 * A line that drew on a file closed to embedding: how far its turn reaches, and every
 * reader of chat text that is embedded or remembered leaves it out, as it leaves out a
 * whisper.
 */

import { buildRecentWindowQuery } from '@/lib/chat/context/turn-recall'
import { partitionMessagesIntoTurns, withoutLinesLeftOut } from '@/lib/chat/context-summary'
import { extractRoomConversation, extractVisibleConversation } from '@/lib/memory/cheap-llm-tasks/chat-tasks'
import { isFoldEligibleMessage, stretchHeardBy, stretchHeardByRoom, stretchWindow } from '@/lib/memory/extraction/window'
import { drewOnClosedFile, isLeftOutOfRoomText } from '@/lib/schemas/chat.types'
import type { Character, ChatParticipantBase, MessageEvent } from '@/lib/schemas/types'
import { buildConversationMessages } from '@/lib/services/chat-message/context-builder.service'
import { buildTurnTranscript, isReadByExtraction, turnDrewOnClosedFile } from '@/lib/services/chat-message/turn-transcript'

let clock = 0
const line = (id: string, participantId: string, over: Partial<MessageEvent> = {}): MessageEvent => ({
  id, type: 'message', role: 'ASSISTANT', content: `Said in ${id}.`, participantId, attachments: [],
  createdAt: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(), ...over,
} as MessageEvent)
const user = (id: string, over: Partial<MessageEvent> = {}) => line(id, 'op', { role: 'USER', ...over })
const MARK = { drewOnClosedFile: true }
const seats = (...controlledBy: Array<'llm' | 'user'>) => controlledBy.map((by, i) => ({
  id: `s${i}`, type: 'CHARACTER', characterId: `c${i}`, controlledBy: by, status: 'active', isActive: true,
})) as unknown as ChatParticipantBase[]
const withUser = { chatType: 'salon', participants: seats('llm', 'llm', 'user') }

describe('turnDrewOnClosedFile', () => {
  it('goes from the line that opened the turn to now, and no further back', () => {
    const turn = [user('u1'), line('a1', 's0', MARK)]
    expect(turnDrewOnClosedFile(turn, withUser)).toBe(true)
    expect(turnDrewOnClosedFile([...turn, user('u2')], withUser)).toBe(false)
    expect(turnDrewOnClosedFile([...turn, user('u2'), line('a2', 's0')], withUser)).toBe(false)
    expect(turnDrewOnClosedFile([], withUser)).toBe(false)
  })

  it('a staff row with the user\'s role opens no turn, and the greeting\'s turn counts', () => {
    expect(turnDrewOnClosedFile([user('u1'), line('a1', 's0', MARK), user('h', { systemSender: 'host' })], withUser)).toBe(true)
    expect(turnDrewOnClosedFile([line('a1', 's0', MARK)], withUser)).toBe(true)
  })

  it('where nobody opens a turn each reply is one: nothing carries over', () => {
    const lines = [line('a1', 's0', MARK), line('t1', 's0', { role: 'TOOL', ...MARK })]
    expect(turnDrewOnClosedFile(lines, { chatType: 'autonomous', participants: seats('llm', 'llm') })).toBe(false)
    expect(turnDrewOnClosedFile(lines, { chatType: 'salon', participants: seats('llm', 'llm') })).toBe(false)
  })

  it('the note of a save in Document Mode carries nothing over, and the note of a character\'s own change does', () => {
    const note = (systemKind: string) => line(systemKind, 's0', { participantId: null, systemSender: 'librarian', systemKind, ...MARK })
    const turn = (systemKind: string) => [user('u1'), line('a1', 's0'), note(systemKind)]
    expect(turnDrewOnClosedFile(turn('saved'), withUser)).toBe(false)
    expect(turnDrewOnClosedFile(turn('saved'), withUser, { id: 'a1' })).toBe(false)
    expect(turnDrewOnClosedFile(turn('edited-by-character'), withUser)).toBe(true)
    expect(turnDrewOnClosedFile([...turn('saved'), line('a2', 's0', MARK)], withUser)).toBe(true)
  })

  it('for a line written again, the turn is the one it stands in', () => {
    const lines = [user('u1'), line('a1', 's0'), line('b1', 's1', MARK), user('u2'), line('a2', 's0')]
    expect(turnDrewOnClosedFile(lines, withUser, lines[1])).toBe(true)
    expect(turnDrewOnClosedFile(lines, withUser, lines[4])).toBe(false)
    const room = { chatType: 'autonomous', participants: seats('llm', 'llm') }
    expect(turnDrewOnClosedFile(lines.slice(1, 3), room, lines[1])).toBe(false)
    expect(turnDrewOnClosedFile(lines.slice(1, 3), room, lines[2])).toBe(true)
  })
})

describe('the rule', () => {
  it.each([
    [{}, false, false],
    [{ targetParticipantIds: [] }, false, false],
    [{ targetParticipantIds: ['s0'] }, false, true],
    [{ drewOnClosedFile: null }, false, false],
    [{ drewOnClosedFile: false }, false, false],
    [{ drewOnClosedFile: true }, true, true],
  ])('%j: drew on a closed file %s, left out of the room\'s text %s', (over, drew, out) => {
    const message = line('a1', 's0', over)
    expect([drewOnClosedFile(message), isLeftOutOfRoomText(message)]).toEqual([drew, out])
  })
})

describe('a marked line', () => {
  const spoken = [user('u1'), line('a1', 's0'), line('a2', 's0', MARK), line('b1', 's1')]

  it('is no material of a turn, for its own speaker or a listener, and holds its place', () => {
    const cast = new Map(['c0', 'c1'].map((id) => [id, { id, name: id } as unknown as Character]))
    const transcript = buildTurnTranscript(spoken.slice(0, 3), withUser.participants, cast, { turnOpenerMessageId: 'u1' })
    expect(transcript.characterSlices.map((slice) => slice.contributingMessageIds)).toEqual([['a1']])
    expect(transcript.latestAssistantMessageId).toBe('a2')
    expect(transcript.latestContributionMessageId).toBe('a1')
    expect(isReadByExtraction(spoken[2])).toBe(false)
  })

  it('is in no stretch: not the fold\'s, the room\'s, nor any seat\'s', () => {
    expect(spoken.filter(isFoldEligibleMessage).map((m) => m.id)).toEqual(['u1', 'a1', 'b1'])
    const window = stretchWindow(spoken, new Map(), null)
    expect(stretchHeardByRoom(window).messages.map((m) => m.id)).toEqual(['u1', 'a1', 'b1'])
    expect(stretchHeardBy(window, 's0', null)!.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'b1'])
  })

  it('is no part of the running summary, nor of what a title is made from', () => {
    expect(partitionMessagesIntoTurns(withoutLinesLeftOut(spoken), 'salon').flatMap((turn) => turn.ids)).toEqual(['u1', 'a1', 'b1'])
    expect(extractRoomConversation(spoken).map((m) => m.content)).not.toContain('Said in a2.')
  })

  it('is searched on by no recall, nor is a tool row that carries the text', () => {
    const tool = line('t1', 's0', { role: 'TOOL', content: JSON.stringify({ toolName: 'doc_read_file', success: true, result: 'the brass key' }), ...MARK })
    const { conversationMessages } = buildConversationMessages([...spoken, tool], false)
    const query = buildRecentWindowQuery(conversationMessages, 'And then?', 's0')
    expect(query).toContain('Said in b1.')
    expect(query).not.toMatch(/Said in a2|brass key/)
  })

  it('stays in the history that a model is sent', () => {
    expect(buildConversationMessages(spoken, false).conversationMessages.map((m) => m.content)).toContain('Said in a2.')
    expect(extractVisibleConversation(spoken).map((m) => m.content)).toContain('Said in a2.')
  })
})
