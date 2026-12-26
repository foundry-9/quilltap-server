/**
 * A note is signed with the name its writer goes by at the time, and its
 * writer can still edit it under another face. Run through the tool executor,
 * which decides the name.
 */

import { executeToolCallWithContext } from '@/lib/chat/tool-executor'
import { getRepositories } from '@/lib/repositories/factory'
import { offeredTools } from '@/lib/tools/effects'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))

interface Note { id: string; chatId: string; messageIndex: number; characterName: string; content: string; createdAt: string }

const NAMES: Record<string, string> = {
  'char-w': 'Wilhelmina', 'char-b': 'Barnaby',
  'char-t1': 'Tobias Wren', 'char-t2': 'Tobias Wren', 'char-o': 'Count Orlov',
}
let notes: Note[]
let rows: Array<Record<string, unknown>>
let seats: Array<Record<string, unknown>>

const wear = (kind: 'on' | 'off', participantId: string, entryIndex: number, effectiveAt: string) => {
  rows.push({
    id: `${participantId}-${entryIndex}`, chatId: 'chat-1', participantId, characterId: participantId.replace('seat', 'char'),
    kind, entryIndex, effectiveAt, createdAt: effectiveAt, announcement: 'swap', knownTo: [], outfitEntryBefore: null,
    disguiseId: 'disguise-1', disguiseName: 'Count Orlov',
    snapshot: kind === 'on'
      ? { disguiseId: 'disguise-1', name: 'Count Orlov', aliases: [], physicalPrompts: {}, takenAt: effectiveAt }
      : null,
  })
}
const saved = (characterName: string, createdAt: string, content = 'Earlier.', messageIndex = 0) =>
  notes.push({ id: `note-${notes.length}`, chatId: 'chat-1', messageIndex, characterName, content, createdAt })

const seat = (id: string, characterId: string, createdAt = '2026-12-01T10:00:00.000Z') =>
  ({ id, characterId, type: 'CHARACTER', status: 'active', isActive: true, createdAt })

beforeEach(() => {
  notes = []
  rows = []
  seats = [seat('seat-w', 'char-w'), seat('seat-b', 'char-b')]
  const find = (chatId: string, index: number, name: string) =>
    notes.find(n => n.chatId === chatId && n.messageIndex === index && n.characterName === name) ?? null
  jest.mocked(getRepositories).mockReturnValue({
    chats: {
      findById: async () => ({
        id: 'chat-1', title: 'A chat', participants: seats,
        createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
      }),
      getMessages: async () => [
        { type: 'message', id: 'm', role: 'USER', content: 'Good evening.', attachments: [], createdAt: '2026-12-01T10:00:00.000Z' },
        { type: 'message', id: 'm2', role: 'USER', content: 'Is anyone in?', attachments: [], createdAt: '2026-12-01T10:01:00.000Z' },
      ],
    },
    characters: {
      findById: async (id: string) => ({ id, name: NAMES[id] }),
      findByIdRaw: async (id: string) => ({ id, name: NAMES[id] }),
    },
    disguiseTimeline: { findByChatId: async () => rows },
    conversationAnnotations: {
      findByMessageIndex: async (chatId: string, index: number, name: string) => find(chatId, index, name),
      upsert: async (input: Omit<Note, 'id' | 'createdAt'>) => {
        const note = find(input.chatId, input.messageIndex, input.characterName)
        if (note) note.content = input.content
        else saved(input.characterName, new Date().toISOString(), input.content, input.messageIndex)
      },
    },
  } as never)
})

const annotate = (callingParticipantId: string | undefined, content = 'Revised.', message_index = 0) =>
  executeToolCallWithContext(
    { name: 'upsert_annotation', arguments: { message_index, content } },
    { chatId: 'chat-1', userId: 'u', callingParticipantId, toolOffer: offeredTools(['upsert_annotation']) },
  )
const kept = () => notes.map(n => [n.characterName, n.content])

it('signs a new note with the disguise name', async () => {
  wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
  const result = await annotate('seat-w')
  expect(result.success).toBe(true)
  expect(kept()).toEqual([['Count Orlov', 'Revised.']])
  expect(JSON.stringify(result)).not.toContain('Wilhelmina')
})

it('signs with the real name when nothing is worn', async () => {
  await annotate('seat-w')
  expect(kept()).toEqual([['Wilhelmina', 'Revised.']])
})

it('edits a note left before the disguise went on, without naming the wearer in the result', async () => {
  saved('Wilhelmina', '2026-12-01T12:00:00.000Z')
  wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
  const result = await annotate('seat-w')
  expect(kept()).toEqual([['Wilhelmina', 'Revised.']])
  expect(JSON.stringify(result)).toContain('updated')
  expect(JSON.stringify(result)).not.toContain('Wilhelmina')
})

it('edits a note left in disguise after the disguise comes off', async () => {
  wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
  saved('Count Orlov', '2026-12-02T12:00:00.000Z')
  wear('off', 'seat-w', 1, '2026-12-03T10:00:00.000Z')
  await annotate('seat-w')
  expect(kept()).toEqual([['Count Orlov', 'Revised.']])
})

it('finds a note whose time was lost to an import', async () => {
  wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
  wear('off', 'seat-w', 1, '2026-12-03T10:00:00.000Z')
  saved('Count Orlov', '2026-12-20T12:00:00.000Z')
  await annotate('seat-w')
  expect(kept()).toEqual([['Count Orlov', 'Revised.']])
})

describe('a disguise passed from hand to hand', () => {
  beforeEach(() => {
    wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
    saved('Count Orlov', '2026-12-02T12:00:00.000Z')
    wear('off', 'seat-w', 1, '2026-12-03T10:00:00.000Z')
    wear('on', 'seat-b', 0, '2026-12-04T10:00:00.000Z')
  })

  it('does not overwrite the note its last wearer left', async () => {
    const result = await annotate('seat-b')
    expect(result.success).toBe(false)
    expect(result.error).toContain('you did not write')
    expect(kept()).toEqual([['Count Orlov', 'Earlier.']])
  })

  it('does not take that note over once it is off again', async () => {
    wear('off', 'seat-b', 1, '2026-12-05T10:00:00.000Z')
    await annotate('seat-b')
    expect(kept()).toEqual([['Count Orlov', 'Earlier.'], ['Barnaby', 'Revised.']])
  })

  it('still lets the one who wrote it edit it', async () => {
    await annotate('seat-w')
    expect(kept()).toEqual([['Count Orlov', 'Revised.']])
  })
})

it('signs a call with no seat as before', async () => {
  await annotate(undefined)
  expect(kept()).toEqual([['Unknown', 'Revised.']])
})

describe('two seats with one name at the same time (#1017)', () => {
  beforeEach(() => {
    seats = [seat('seat-t1', 'char-t1'), seat('seat-t2', 'char-t2')]
  })

  it('does not overwrite the first one\'s note', async () => {
    expect((await annotate('seat-t1', 'First.')).success).toBe(true)
    const second = await annotate('seat-t2', 'Second.')
    expect(second.success).toBe(false)
    expect(second.error).toContain('another character of the same name')
    expect(kept()).toEqual([['Tobias Wren', 'First.']])
  })

  it('lets each annotate a message the other has not', async () => {
    await annotate('seat-t1', 'First.', 0)
    expect((await annotate('seat-t2', 'Second.', 1)).success).toBe(true)
    expect(notes.map(n => [n.messageIndex, n.content])).toEqual([[0, 'First.'], [1, 'Second.']])
  })

  it('knows a note written before the second one joined', async () => {
    seats[1] = seat('seat-t2', 'char-t2', '2026-12-03T10:00:00.000Z')
    saved('Tobias Wren', '2026-12-02T12:00:00.000Z')
    expect((await annotate('seat-t2', 'Second.')).success).toBe(false)
    expect(kept()).toEqual([['Tobias Wren', 'Earlier.']])
    expect((await annotate('seat-t1', 'First, revised.')).success).toBe(true)
    expect(kept()).toEqual([['Tobias Wren', 'First, revised.']])
  })

  it('does not take over a note left under a name another seat shared', async () => {
    saved('Tobias Wren', '2026-12-01T12:00:00.000Z')
    wear('on', 'seat-t2', 0, '2026-12-02T10:00:00.000Z')
    expect((await annotate('seat-t2', 'Second.')).success).toBe(true)
    expect(kept()).toEqual([['Tobias Wren', 'Earlier.'], ['Count Orlov', 'Second.']])
  })

  it('covers a disguise that shares a seated character\'s own name', async () => {
    seats = [seat('seat-w', 'char-w'), seat('seat-o', 'char-o')]
    wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
    saved('Count Orlov', '2026-12-02T12:00:00.000Z')
    expect((await annotate('seat-w')).success).toBe(false)
    expect((await annotate('seat-o')).success).toBe(false)
    expect(kept()).toEqual([['Count Orlov', 'Earlier.']])
  })
})
