/**
 * @jest-environment node
 *
 * The outward door's room reads: `loadOutwardCast`'s `charactersOnly` (exactly
 * the characters handed in, no top-up read) and the `{{user}}` binding — a
 * present user seat wins over one that has left, and the "speaking as" choice
 * is an option of the one resolver (`loadUserBinding`).
 */

import { loadOutwardCast, loadUserBinding, ROOM_VIEWER, EMPTY_DISGUISE_LEDGER } from '@/lib/characters/outward'
import { getRepositories } from '@/lib/repositories/factory'
import type { ChatParticipantBase } from '@/lib/schemas/types'

const person = (id: string, name: string) => ({ id, name, aliases: [], pronouns: null, physicalDescription: null, description: `${name}, described` })
const seat = (id: string, characterId: string, controlledBy: 'user' | 'llm', status: string, displayOrder: number) =>
  ({ id, type: 'CHARACTER', characterId, controlledBy, status, displayOrder }) as unknown as ChatParticipantBase

const old = person('char-old', 'Old Persona')
const pip = person('char-pip', 'Pip')
const jo = person('char-jo', 'Jo')
const npc = person('char-npc', 'Jeeves')

let findByIds: jest.Mock

beforeEach(() => {
  findByIds = jest.fn(async (ids: string[]) => [old, pip, jo, npc].filter(c => ids.includes(c.id)))
  jest.mocked(getRepositories).mockReturnValue({
    characters: { findByIds },
    disguiseTimeline: { findByChatId: jest.fn(async () => []) },
  } as never)
})

describe('loadOutwardCast', () => {
  const chat = { id: 'chat-1', participants: [seat('s-pip', 'char-pip', 'user', 'active', 0), seat('s-npc', 'char-npc', 'llm', 'active', 1)] }

  it('tops up the characters it was not handed', async () => {
    const cast = await loadOutwardCast(chat, ROOM_VIEWER, { characters: [pip] })
    expect(findByIds).toHaveBeenCalledWith(['char-npc'])
    expect(cast.seat('s-npc')?.outward.name).toBe('Jeeves')
  })

  it('with charactersOnly reads no character and leaves the rest out', async () => {
    const cast = await loadOutwardCast(chat, ROOM_VIEWER, { characters: [pip], charactersOnly: true, ledger: EMPTY_DISGUISE_LEDGER })
    expect(findByIds).not.toHaveBeenCalled()
    expect(cast.seat('s-pip')?.outward.name).toBe('Pip')
    expect(cast.seat('s-npc')).toBeNull()
  })
})

describe('the {{user}} binding', () => {
  it('binds a present user seat over an earlier one that has left', async () => {
    const chat = {
      id: 'chat-1',
      participants: [seat('s-old', 'char-old', 'user', 'removed', 0), seat('s-pip', 'char-pip', 'user', 'active', 1)],
    }
    expect((await loadUserBinding(chat))?.name).toBe('Pip')
  })

  it('falls back to the first user seat when none is present', async () => {
    const chat = { id: 'chat-1', participants: [seat('s-old', 'char-old', 'user', 'removed', 0)] }
    expect((await loadUserBinding(chat))?.name).toBe('Old Persona')
  })

  it('binds the seat the human is speaking as, on request', async () => {
    const chat = {
      id: 'chat-1',
      participants: [seat('s-pip', 'char-pip', 'user', 'active', 0), seat('s-jo', 'char-jo', 'user', 'active', 1)],
    }
    expect((await loadUserBinding(chat))?.name).toBe('Pip')
    expect((await loadUserBinding(chat, { speakingAs: { activeTypingParticipantId: 's-jo' } }))).toEqual({
      participantId: 's-jo', characterId: 'char-jo', name: 'Jo', description: 'Jo, described',
    })
  })

  it('is null for a chat with no seats', async () => {
    expect(await loadUserBinding({ id: 'chat-1', participants: [] })).toBeNull()
  })
})
