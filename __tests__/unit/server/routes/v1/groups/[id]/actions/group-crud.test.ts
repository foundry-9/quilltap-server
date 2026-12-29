/**
 * Deleting a group, and who may join one: the group's memberships, store links
 * and history go before the group does, its stores are only unlinked, and an
 * archived character is not added.
 */

import { deleteHistoryOfOwner } from '@/lib/history/manage'
import { handleAddMember, handleDeleteGroup, handleGetMembers, handleRemoveMember } from '@/server/routes/v1/groups/[id]/actions/group-crud'

jest.mock('@/lib/history/manage', () => ({ assertHistoryReadable: jest.fn(), deleteHistoryOfOwner: jest.fn() }))

const CHARACTER = '11111111-1111-4111-8111-111111111111'
const order: string[] = []
const step = (name: string) => jest.fn(async () => { order.push(name) })
const repos = {
  groups: { findById: jest.fn(), delete: step('group') },
  groupCharacterMembers: { deleteByGroupId: step('members'), addMember: jest.fn(), removeMember: jest.fn(), findByGroupId: jest.fn() },
  groupDocMountLinks: { deleteByGroupId: step('store links') },
  characters: { findById: jest.fn(), findByIdRaw: jest.fn() },
}
const ctx = { user: { id: 'u1' }, repos } as never
const body = (characterId: string) =>
  new Request('http://localhost/api/v1/groups/group-1', { method: 'POST', body: JSON.stringify({ characterId }) })

beforeEach(() => {
  jest.clearAllMocks()
  order.length = 0
  repos.groups.findById.mockResolvedValue({ id: 'group-1', name: 'The Lamplighters' })
  jest.mocked(deleteHistoryOfOwner).mockImplementation((async () => { order.push('history') }) as never)
})

it('deletes what belongs to the group, and the group last', async () => {
  expect((await handleDeleteGroup('group-1', ctx)).status).toBe(200)
  expect(order).toEqual(['members', 'store links', 'history', 'group'])
  expect(deleteHistoryOfOwner).toHaveBeenCalledWith('group', 'group-1')
  for (const gone of [repos.groups.delete, repos.groupCharacterMembers.deleteByGroupId, repos.groupDocMountLinks.deleteByGroupId]) {
    expect(gone).toHaveBeenCalledWith('group-1')
  }
})

it('leaves the group standing when its history cannot be deleted, and touches nothing of a group that is not there', async () => {
  jest.mocked(deleteHistoryOfOwner).mockRejectedValueOnce(new Error('disk'))
  await expect(handleDeleteGroup('group-1', ctx)).rejects.toThrow('disk')
  expect(repos.groups.delete).not.toHaveBeenCalled()

  order.length = 0
  repos.groups.findById.mockResolvedValue(null)
  expect((await handleDeleteGroup('group-1', ctx)).status).toBe(404)
  expect(order).toEqual([])
})

it('adds a character, but not an archived or a missing one', async () => {
  repos.characters.findById.mockResolvedValueOnce({ id: CHARACTER, archivedAt: '2026-01-01T00:00:00.000Z' }).mockResolvedValueOnce(null)
  expect((await handleAddMember(body(CHARACTER), 'group-1', ctx)).status).toBe(400)
  expect((await handleAddMember(body(CHARACTER), 'group-1', ctx)).status).toBe(400)
  expect(repos.groupCharacterMembers.addMember).not.toHaveBeenCalled()
  repos.characters.findById.mockResolvedValueOnce({ id: CHARACTER, archivedAt: null })
  expect((await handleAddMember(body(CHARACTER), 'group-1', ctx)).status).toBe(200)
  expect(repos.groupCharacterMembers.addMember).toHaveBeenCalledWith('group-1', CHARACTER)
  expect((await handleRemoveMember(body(CHARACTER), 'group-1', ctx)).status).toBe(200)
  expect(repos.groupCharacterMembers.removeMember).toHaveBeenCalledWith('group-1', CHARACTER)
})

it('lists the members from their rows, archived ones marked and lost ones left out', async () => {
  repos.groupCharacterMembers.findByGroupId.mockResolvedValue([{ characterId: 'a' }, { characterId: 'b' }, { characterId: 'lost' }])
  repos.characters.findByIdRaw.mockImplementation(async (id: string) =>
    id === 'lost' ? null : { id, name: id.toUpperCase(), archivedAt: id === 'b' ? '2026-01-01' : undefined })
  expect(await (await handleGetMembers('group-1', ctx)).json()).toEqual({
    members: [{ id: 'a', name: 'A', archivedAt: null }, { id: 'b', name: 'B', archivedAt: '2026-01-01' }],
  })
  expect(repos.characters.findById).not.toHaveBeenCalled()
})
