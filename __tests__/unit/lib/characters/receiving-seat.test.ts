/**
 * Whom a hand-over by name means (`lib/characters/outward/receiving-seat.ts`),
 * the one answer that `inventory_give` and `wardrobe_create` share: what the
 * giver knows the seats by, and nobody on a guess.
 */

import { InvalidRowError } from '@/lib/database/repository-errors'
import { findReceivingSeat } from '@/lib/characters/outward'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import type { ChatParticipantBase } from '@/lib/schemas/types'

const THEN = '2026-12-02T10:00:00.000Z'
const person = (id: string, name: string, archivedAt: string | null = null) => ({ id, name, archivedAt })
const seat = (characterId: string, over: Record<string, unknown> = {}) => ({
  id: `seat-${characterId}`, characterId, type: 'CHARACTER', status: 'active', controlledBy: 'llm', displayOrder: 0, ...over,
}) as unknown as ChatParticipantBase
/** This character's seat goes by `name`, and only those in `knownTo` know whose it is. */
const disguised = (characterId: string, name: string, knownTo: string[] = []) => ({
  id: `row-${characterId}`, chatId: 'chat-1', participantId: `seat-${characterId}`, characterId, kind: 'on', entryIndex: 0,
  effectiveAt: THEN, createdAt: THEN, disguiseId: 'disguise-1', disguiseName: name, announcement: 'swap', knownTo, outfitEntryBefore: null,
  snapshot: { disguiseId: 'disguise-1', name, aliases: [], physicalPrompts: {}, takenAt: THEN },
})

let repos: FakeRepositories
function room(people: ReturnType<typeof person>[], ledger: unknown[] = []) {
  repos = useFakeRepositories({
    characters: { findByIdRaw: async (id) => (people.find((one) => one.id === id) ?? null) as never },
    disguiseTimeline: { findByChatId: async () => ledger as never },
  })
}
const find = (to: string, ...seats: ChatParticipantBase[]) => findReceivingSeat(repos.container, { id: 'chat-1', participants: seats }, 'giver', to)

const GIVER = person('giver', 'Odile')

it('counts a disguise that borrows a name that is in the room', async () => {
  room([GIVER, person('c-sam', 'Sam'), person('wil', 'Wilhelmina')], [disguised('wil', 'Sam')])
  const seats = [seat('giver'), seat('c-sam'), seat('wil')]
  expect(await find('Sam', ...seats)).toEqual({ kind: 'several' })
  // The name behind the disguise is not one the giver can use.
  expect(await find('Wilhelmina', ...seats)).toEqual({ kind: 'none' })
})

it('finds a disguised seat by the name it wears, and says no other', async () => {
  room([GIVER, person('wil', 'Wilhelmina')], [disguised('wil', 'Count Orlov')])
  expect(await find('count orlov', seat('giver'), seat('wil'))).toEqual({ kind: 'found', characterId: 'wil', name: 'Count Orlov', archived: false })
})

it('does not take one character on two seats for two', async () => {
  room([GIVER, person('c-sam', 'Sam')])
  expect(await find('Sam', seat('giver'), seat('c-sam'), seat('c-sam', { id: 'seat-again' }))).toMatchObject({ kind: 'found', characterId: 'c-sam' })
})

it('leaves out a namesake who has been removed from the chat', async () => {
  room([GIVER, person('c-sam', 'Sam'), person('c-sam-2', 'Sam')])
  expect(await find('Sam', seat('giver'), seat('c-sam', { status: 'removed' }), seat('c-sam-2'))).toMatchObject({ kind: 'found', characterId: 'c-sam-2' })
})

it('finds the giver, and an archived character, when nobody else goes by the name', async () => {
  room([person('giver', 'Sam'), person('old', 'Sam', THEN)])
  expect(await find('Sam', seat('giver'), seat('old'))).toMatchObject({ kind: 'found', characterId: 'giver' })
  room([GIVER, person('old', 'Sam', THEN)])
  expect(await find('Sam', seat('giver'), seat('old'))).toMatchObject({ kind: 'found', characterId: 'old', archived: true })
})

it('goes on without a character whose row is damaged', async () => {
  room([GIVER, person('c-sam', 'Sam')])
  const read = repos.mocks.characters.findByIdRaw.getMockImplementation()!
  repos.mocks.characters.findByIdRaw.mockImplementation(async (id) => {
    if (id === 'hurt') throw new InvalidRowError('characters', id, ['name: expected a string'])
    return read(id)
  })
  expect(await find('Sam', seat('giver'), seat('hurt'), seat('c-sam'))).toMatchObject({ kind: 'found', characterId: 'c-sam' })
})

it('answers nobody, and throws, when the room cannot be read', async () => {
  const seats = [seat('giver'), seat('c-sam')]
  room([GIVER, person('c-sam', 'Sam')])
  repos.failReads('characters', 'findByIdRaw')
  await expect(find('Sam', ...seats)).rejects.toMatchObject({ code: 'READ_FAILED' })
  room([GIVER, person('c-sam', 'Sam')])
  repos.failReads('disguiseTimeline', 'findByChatId')
  await expect(find('Sam', ...seats)).rejects.toMatchObject({ code: 'READ_FAILED' })
})
