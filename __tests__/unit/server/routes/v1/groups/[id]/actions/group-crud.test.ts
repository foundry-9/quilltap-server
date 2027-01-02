/**
 * What the delete of a group answers, and who may join one: an archived character
 * is not added. What the delete takes is tested on real databases:
 * `project-group-delete.integration.test.ts`.
 */

jest.mock('@/lib/projects/delete-owner', () => ({ deleteStoreOwner: jest.fn() }))

import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { deleteStoreOwner } from '@/lib/projects/delete-owner'
import { handleAddMember, handleDeleteGroup, handleGetMembers, handleRemoveMember } from '@/server/routes/v1/groups/[id]/actions/group-crud'

const CHARACTER = '11111111-1111-4111-8111-111111111111'
let repos: FakeRepositories['mocks']
let ctx: never
const body = (characterId: string) =>
  new Request('http://localhost/api/v1/groups/group-1', { method: 'POST', body: JSON.stringify({ characterId }) })

beforeEach(() => {
  const fake = useFakeRepositories({
    groups: { findById: async () => ({ id: 'group-1', name: 'The Lamplighters' }) as never },
    groupCharacterMembers: { addMember: async () => ({}) as never, removeMember: async () => true },
  })
  repos = fake.mocks
  ctx = { user: { id: 'u1' }, repos: fake.container } as never
})

it('answers a deleted group, one that is not there, and a delete that failed', async () => {
  jest.mocked(deleteStoreOwner)
    .mockResolvedValueOnce({ chats: 0, files: 0, owedBy: [] }).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('disk'))
  expect((await handleDeleteGroup('group-1', ctx)).status).toBe(200)
  expect(deleteStoreOwner).toHaveBeenCalledWith('group', 'group-1')
  expect((await handleDeleteGroup('group-1', ctx)).status).toBe(404)
  await expect(handleDeleteGroup('group-1', ctx)).rejects.toThrow('disk')
})

it('adds a character, but not an archived or a missing one', async () => {
  repos.characters.findById.mockResolvedValueOnce({ id: CHARACTER, archivedAt: '2026-01-01T00:00:00.000Z' } as never).mockResolvedValueOnce(null)
  expect((await handleAddMember(body(CHARACTER), 'group-1', ctx)).status).toBe(400)
  expect((await handleAddMember(body(CHARACTER), 'group-1', ctx)).status).toBe(400)
  expect(repos.groupCharacterMembers.addMember).not.toHaveBeenCalled()
  repos.characters.findById.mockResolvedValueOnce({ id: CHARACTER, archivedAt: null } as never)
  expect((await handleAddMember(body(CHARACTER), 'group-1', ctx)).status).toBe(200)
  expect(repos.groupCharacterMembers.addMember).toHaveBeenCalledWith('group-1', CHARACTER)
  expect((await handleRemoveMember(body(CHARACTER), 'group-1', ctx)).status).toBe(200)
  expect(repos.groupCharacterMembers.removeMember).toHaveBeenCalledWith('group-1', CHARACTER)
})

it('lists the members from their rows, archived ones marked and lost ones left out', async () => {
  repos.groupCharacterMembers.findByGroupId.mockResolvedValue([{ characterId: 'a' }, { characterId: 'b' }, { characterId: 'lost' }] as never)
  repos.characters.findByIdRaw.mockImplementation(async (id: string) =>
    (id === 'lost' ? null : { id, name: id.toUpperCase(), archivedAt: id === 'b' ? '2026-01-01' : undefined }) as never)
  expect(await (await handleGetMembers('group-1', ctx)).json()).toEqual({
    members: [{ id: 'a', name: 'A', archivedAt: null }, { id: 'b', name: 'B', archivedAt: '2026-01-01' }],
  })
  expect(repos.characters.findById).not.toHaveBeenCalled()
})
