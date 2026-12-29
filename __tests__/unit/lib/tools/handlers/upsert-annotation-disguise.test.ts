/**
 * A note is signed with the name its writer goes by at the time, and its
 * writer can still edit it under another face. Run through the tool executor,
 * which decides the name.
 */

import { executeToolCallWithContext } from '@/lib/chat/tool-executor'
import { getRepositories } from '@/lib/repositories/factory'
import { offeredTools } from '@/lib/tools/effects'

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))

interface Note { id: string; chatId: string; messageIndex: number; characterName: string; content: string; createdAt: string; participantId: string | null }

const REAL_NAMES: Record<string, string> = {
  'char-w': 'Wilhelmina', 'char-b': 'Barnaby',
  'char-t1': 'Tobias Wren', 'char-t2': 'Tobias Wren', 'char-o': 'Count Orlov',
}
let NAMES: Record<string, string>
let notes: Note[]
/** The note is deleted between the tool's read and its write. */
let goneMeanwhile = false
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
/** A note already there; one from before 5.0.3 has no seat on record. */
const saved = (characterName: string, createdAt: string, content = 'Earlier.', messageIndex = 0, participantId: string | null = null) =>
  notes.push({ id: `note-${notes.length}`, chatId: 'chat-1', messageIndex, characterName, content, createdAt, participantId })

const seat = (id: string, characterId: string, createdAt = '2026-12-01T10:00:00.000Z') =>
  ({ id, characterId, type: 'CHARACTER', status: 'active', isActive: true, createdAt })

beforeEach(() => {
  NAMES = { ...REAL_NAMES }
  notes = []
  goneMeanwhile = false
  rows = []
  seats = [seat('seat-w', 'char-w'), seat('seat-b', 'char-b')]
  const at = (chatId: string, index: number) => notes.filter(n => n.chatId === chatId && n.messageIndex === index)
  const bySeat = (chatId: string, index: number, seatId: string) => at(chatId, index).find(n => n.participantId === seatId) ?? null
  const unseated = (chatId: string, index: number, name: string) =>
    at(chatId, index).find(n => n.participantId === null && n.characterName === name) ?? null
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
      findBySeat: async (chatId: string, index: number, seatId: string) => bySeat(chatId, index, seatId),
      findUnseatedByName: async (chatId: string, index: number, name: string) => unseated(chatId, index, name),
      update: async (id: string, patch: Partial<Note>) => {
        if (goneMeanwhile) return null
        return Object.assign(notes.find(n => n.id === id)!, patch)
      },
      upsert: async (input: Omit<Note, 'id' | 'createdAt'>) => {
        const note = input.participantId
          ? bySeat(input.chatId, input.messageIndex, input.participantId)
          : unseated(input.chatId, input.messageIndex, input.characterName)
        if (note) note.content = input.content
        else saved(input.characterName, new Date().toISOString(), input.content, input.messageIndex, input.participantId)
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

it('does not say that a note deleted meanwhile was revised', async () => {
  saved('Barnaby', '2026-12-01T12:00:00.000Z', 'Earlier.', 0, 'seat-b')
  goneMeanwhile = true
  expect(await annotate('seat-b')).toMatchObject({ success: false, error: expect.stringContaining('no longer there') })
})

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
  await annotate(undefined, 'First.')
  await annotate(undefined)
  expect(kept()).toEqual([['Unknown', 'Revised.']])
  expect(notes[0].participantId).toBeNull()
})

describe('two seats with one name at the same time (#1017)', () => {
  beforeEach(() => {
    seats = [seat('seat-t1', 'char-t1'), seat('seat-t2', 'char-t2')]
  })

  const signed = () => notes.map(n => [n.participantId, n.characterName, n.content])

  it('keeps both notes, and each edits only its own', async () => {
    expect((await annotate('seat-t1', 'First.')).success).toBe(true)
    const second = await annotate('seat-t2', 'Second.')
    expect(second.success).toBe(true)
    expect(JSON.stringify(second)).toContain('created')
    expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'First.'], ['seat-t2', 'Tobias Wren', 'Second.']])

    expect(JSON.stringify(await annotate('seat-t1', 'First, revised.'))).toContain('updated')
    await annotate('seat-t2', 'Second, revised.')
    expect(signed()).toEqual([
      ['seat-t1', 'Tobias Wren', 'First, revised.'],
      ['seat-t2', 'Tobias Wren', 'Second, revised.'],
    ])
  })

  it('leaves a note with its writer after the writer is renamed', async () => {
    await annotate('seat-t1', 'First.')
    NAMES['char-t1'] = 'Silas Wren'
    await annotate('seat-t2', 'Second.')
    expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'First.'], ['seat-t2', 'Tobias Wren', 'Second.']])
    await annotate('seat-t1', 'First, revised.')
    expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'First, revised.'], ['seat-t2', 'Tobias Wren', 'Second.']])
  })

  it('does not hand a note to a character renamed into its name', async () => {
    seats = [seat('seat-w', 'char-w'), seat('seat-b', 'char-b')]
    await annotate('seat-w', 'First.')
    NAMES['char-w'] = 'Augusta'
    NAMES['char-b'] = 'Wilhelmina'
    await annotate('seat-b', 'Second.')
    expect(signed()).toEqual([['seat-w', 'Wilhelmina', 'First.'], ['seat-b', 'Wilhelmina', 'Second.']])
  })

  it('leaves a note with a seat that has left the chat', async () => {
    await annotate('seat-t1', 'First.')
    seats[0] = { ...seats[0], status: 'removed', isActive: false }
    await annotate('seat-t2', 'Second.')
    expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'First.'], ['seat-t2', 'Tobias Wren', 'Second.']])
  })

  it('lets a disguise worn by two in turn carry a note of each', async () => {
    seats = [seat('seat-w', 'char-w'), seat('seat-b', 'char-b')]
    wear('on', 'seat-w', 0, '2026-12-02T10:00:00.000Z')
    await annotate('seat-w', 'First.')
    wear('off', 'seat-w', 1, '2026-12-03T10:00:00.000Z')
    wear('on', 'seat-b', 0, '2026-12-04T10:00:00.000Z')
    await annotate('seat-b', 'Second.')
    expect(signed()).toEqual([['seat-w', 'Count Orlov', 'First.'], ['seat-b', 'Count Orlov', 'Second.']])
  })

  it('treats two seats of one character as one writer', async () => {
    seats[1] = seat('seat-t1-again', 'char-t1')
    await annotate('seat-t1', 'First.')
    await annotate('seat-t1-again', 'Revised.')
    expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'Revised.']])
  })

  describe('a note with no seat on record', () => {
    it('is refused to both when either may have written it', async () => {
      saved('Tobias Wren', '2026-12-01T12:00:00.000Z')
      for (const id of ['seat-t1', 'seat-t2']) {
        const result = await annotate(id)
        expect(result.success).toBe(false)
        expect(result.error).toContain('another character of the same name')
      }
      expect(signed()).toEqual([[null, 'Tobias Wren', 'Earlier.']])
    })

    it('goes to the one who was there when it was written, and is that seat\'s from then on', async () => {
      seats[1] = seat('seat-t2', 'char-t2', '2026-12-03T10:00:00.000Z')
      saved('Tobias Wren', '2026-12-02T12:00:00.000Z')
      expect((await annotate('seat-t2', 'Second.')).success).toBe(false)
      expect(signed()).toEqual([[null, 'Tobias Wren', 'Earlier.']])
      expect((await annotate('seat-t1', 'First, revised.')).success).toBe(true)
      expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'First, revised.']])
      expect((await annotate('seat-t2', 'Second.')).success).toBe(true)
      expect(signed()).toEqual([['seat-t1', 'Tobias Wren', 'First, revised.'], ['seat-t2', 'Tobias Wren', 'Second.']])
    })

    it('is not taken over when it was left under a name another seat shared', async () => {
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
})
