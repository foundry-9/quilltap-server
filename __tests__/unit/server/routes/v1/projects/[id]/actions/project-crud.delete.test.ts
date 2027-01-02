/**
 * What the delete of a project answers (`handleDeleteProject`). What it deletes is
 * tested on real databases: `project-group-delete.integration.test.ts`.
 */

jest.mock('@/lib/projects/delete-owner', () => ({ deleteStoreOwner: jest.fn() }))

import { deleteStoreOwner } from '@/lib/projects/delete-owner'
import { handleDeleteProject } from '@/server/routes/v1/projects/[id]/actions/project-crud'

const ctx = {} as never

it('names the stores whose files carry the id of the project still', async () => {
  const owedBy = [{ id: 'store-1', name: 'The Lamp Room', reason: 'frozen' as const }]
  jest.mocked(deleteStoreOwner).mockResolvedValueOnce({ chats: 2, files: 3, owedBy })
  const res = await handleDeleteProject('project-1', ctx)
  expect([res.status, await res.json()]).toEqual([200, { success: true, owedBy }])
  expect(deleteStoreOwner).toHaveBeenCalledWith('project', 'project-1')
})

it('is a 404 when there is no such project, and a 500 when it could not be deleted', async () => {
  jest.mocked(deleteStoreOwner).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('disk'))
  expect((await handleDeleteProject('project-1', ctx)).status).toBe(404)
  expect((await handleDeleteProject('project-1', ctx)).status).toBe(500)
})
