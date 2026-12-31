/**
 * Deleting a project (`handleDeleteProject`): its chats stop naming it, and
 * every file filed for it by subject stops naming it too (refactor 4.17
 * Phase 11: an older `files` row's `projectId` became its link's subject, so
 * `deleteWithItsId` replaces clearing the rows). The files
 * themselves stay where they are.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/history/manage', () => ({
  assertHistoryReadable: jest.fn(async () => undefined),
  deleteHistoryOfOwner: jest.fn(async () => undefined),
}))

jest.mock('@/lib/file-storage/deleted-ids', () => ({ deleteWithItsId: jest.fn() }))

import { deleteWithItsId } from '@/lib/file-storage/deleted-ids'
import { handleDeleteProject } from '@/server/routes/v1/projects/[id]/actions/project-crud'

const PROJECT_ID = 'project-1'

function makeCtx(project: unknown = { id: PROJECT_ID }) {
  const order: string[] = []
  jest.mocked(deleteWithItsId).mockReset().mockImplementation(async (_kind, _id, remove) => {
    order.push('subjects')
    await remove()
    return { files: 3, owedBy: [] }
  })
  return {
    order,
    ctx: {
      user: { id: 'user-1' },
      repos: {
        projects: {
          findById: jest.fn(async () => project),
          delete: jest.fn(async () => {
            order.push('project')
            return true
          }),
        },
        chats: {
          findByProjectId: jest.fn(async () => [{ id: 'chat-1' }, { id: 'chat-2' }]),
          update: jest.fn(async () => null),
        },
        docMountFileLinks: {
          moveLink: jest.fn(),
        },
      },
    },
  }
}

describe('handleDeleteProject', () => {
  it('unfiles every link filed for the project, clears its chats, then deletes it', async () => {
    const { ctx, order } = makeCtx()

    const res = await handleDeleteProject(PROJECT_ID, ctx as never)

    expect(res.status).toBe(200)
    expect(ctx.repos.chats.update).toHaveBeenCalledWith('chat-1', { projectId: null })
    expect(ctx.repos.chats.update).toHaveBeenCalledWith('chat-2', { projectId: null })
    expect(deleteWithItsId).toHaveBeenCalledWith('project', PROJECT_ID, expect.any(Function))
    expect(ctx.repos.projects.delete).toHaveBeenCalledWith(PROJECT_ID)
    expect(order).toEqual(['subjects', 'project'])
    // No file is moved: the files stay where they are.
    expect(ctx.repos.docMountFileLinks.moveLink).not.toHaveBeenCalled()
  })

  it('answers 404 and touches nothing for a project that does not exist', async () => {
    const { ctx } = makeCtx(null)

    const res = await handleDeleteProject(PROJECT_ID, ctx as never)

    expect(res.status).toBe(404)
    expect(deleteWithItsId).not.toHaveBeenCalled()
    expect(ctx.repos.projects.delete).not.toHaveBeenCalled()
  })
})
