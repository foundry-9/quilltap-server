/** `handleAddParticipant`: who may take a new seat, and the profile it gets. */

import { useFakeRepositories, type FakeRepositories, type Stubs } from '../../../../../../helpers/fake-repositories'
import { handleAddParticipant } from '@/server/routes/v1/chats/[id]/helpers'

const CHAT = '11111111-1111-4111-8111-111111111111'
const CHARACTER = '22222222-2222-4222-8222-222222222222'
const LIVE = '33333333-3333-4333-8333-333333333333'
const DELETED = '44444444-4444-4444-8444-444444444444'

let repos: FakeRepositories

const connections = (profiles: string[]): Stubs['connections'] => ({
  findById: async (id) => (profiles.includes(id) ? { id } : null) as never,
  findDefault: async () => null,
  findAll: async () => profiles.map((id) => ({ id })) as never,
})

function open(character: object | null, profiles = [LIVE]) {
  repos = useFakeRepositories({
    characters: { findById: async () => character as never },
    connections: connections(profiles),
    chats: { addParticipant: async (id, seat) => ({ id, tags: [], participants: [seat] }) as never },
  })
}
const add = (more: object = {}) =>
  handleAddParticipant(CHAT, { type: 'CHARACTER', characterId: CHARACTER, ...more }, 1, repos.container, { row: null } as never)
const seated = () => repos.mocks.chats.addParticipant.mock.calls.map(([, seat]) => seat)

it('refuses an archived character, and seats nobody', async () => {
  open({ id: CHARACTER, name: 'Ida', archivedAt: '2026-01-01T00:00:00.000Z' })
  expect(await add()).toMatchObject({ status: 409, error: expect.stringContaining('Ida is archived') })
  expect(seated()).toEqual([])
})

it('refuses a character that is not there', async () => {
  open(null)
  expect(await add()).toEqual({ status: 404, error: 'Character not found' })
})

it.each([
  ['the one asked for', { connectionProfileId: LIVE }, LIVE],
  ['another, for a deleted one', { connectionProfileId: DELETED }, LIVE],
  ['another, when none is named', {}, LIVE],
  ['none, for a deleted one on a seat the operator plays', { connectionProfileId: DELETED, controlledBy: 'user' }, null],
])('gives the seat %s', async (_what, asked, expected) => {
  open({ id: CHARACTER, name: 'Ida' })
  await add(asked)
  expect(seated()).toEqual([expect.objectContaining({ connectionProfileId: expected })])
})

it.each([
  [{}, 400],
  [{ connectionProfileId: DELETED }, 404],
])('refuses a seat for the model when there is no profile at all (%j)', async (asked, status) => {
  open({ id: CHARACTER, name: 'Ida' }, [])
  expect(await add(asked)).toMatchObject({ status })
  expect(seated()).toEqual([])
})
