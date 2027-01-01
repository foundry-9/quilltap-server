/**
 * Taking a chat out of a project (`DELETE /api/v1/projects/[id]?action=remove-chat`)
 * touches only a chat that is in that project: one moved to another project
 * meanwhile stays there.
 */

import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { handleRemoveChat } from '@/server/routes/v1/projects/[id]/actions/chats'

const HERE = 'project-here'
const CHAT = 'a3c0a6a5-6f0e-4d55-9d53-0a7f3d1f6c11'

function setUp(chat: { projectId: string | null } | null) {
  const repos = fakeRepositories({
    projects: { findById: async (id) => ({ id, name: 'Almanac' }) as never },
    chats: {
      findById: async () => (chat ? { id: CHAT, ...chat } : null) as never,
      update: async (id, patch) => ({ id, ...patch }) as never,
    },
  })
  const remove = () => handleRemoveChat(
    new Request(`http://localhost/api/v1/projects/${HERE}?action=remove-chat`, { method: 'DELETE', body: JSON.stringify({ chatId: CHAT }) }),
    HERE,
    { repos: repos.container, user: { id: 'user-1' } } as never,
  )
  return { repos, remove }
}

it('takes a chat out of the project it is in', async () => {
  const { repos, remove } = setUp({ projectId: HERE })
  expect((await remove()).status).toBe(200)
  expect(repos.mocks.chats.update).toHaveBeenCalledWith(CHAT, { projectId: null })
})

it.each([['in another project', 'project-there'], ['in no project', null]])('refuses a chat that is %s, and leaves it there', async (_where, projectId) => {
  const { repos, remove } = setUp({ projectId })
  const response = await remove()
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: 'That chat is not in this project' })
  expect(repos.mocks.chats.update).not.toHaveBeenCalled()
})

it('answers 404 for a chat that is gone', async () => {
  const { repos, remove } = setUp(null)
  expect((await remove()).status).toBe(404)
  expect(repos.mocks.chats.update).not.toHaveBeenCalled()
})

it('does not take a chat that could not be read for one that is gone', async () => {
  const { repos, remove } = setUp({ projectId: HERE })
  repos.failReads('chats', 'findById')
  await expect(remove()).rejects.toMatchObject({ code: 'READ_FAILED' })
  expect(repos.mocks.chats.update).not.toHaveBeenCalled()
})
