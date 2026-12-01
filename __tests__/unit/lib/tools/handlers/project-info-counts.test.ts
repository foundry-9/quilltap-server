/**
 * `project_info get_info` counts a project's chats, files and memories with
 * one COUNT each (every table indexes `projectId`), never by loading every
 * chat, file and memory in the instance — memories with their embeddings —
 * and filtering in JS.
 */

import { executeProjectInfoTool } from '@/lib/tools/handlers/project-info-handler'
import { getRepositories } from '@/lib/repositories/factory'

const PROJECT = 'project-1'

function countRepo(n: number) {
  return { count: jest.fn().mockResolvedValue(n), findAll: jest.fn().mockResolvedValue([]) }
}

describe('project_info get_info — counts', () => {
  it('counts each table by projectId in SQL', async () => {
    const chats = countRepo(4)
    const files = countRepo(9)
    const memories = countRepo(31)
    jest.mocked(getRepositories).mockReturnValue({
      projects: {
        findById: jest.fn().mockResolvedValue({
          id: PROJECT, name: 'The Estate', description: null, allowAnyCharacter: true,
          characterRoster: [], officialMountPointId: null,
        }),
      },
      characters: { findById: jest.fn() },
      chats,
      files,
      memories,
      projectDocMountLinks: { findByProjectId: jest.fn().mockResolvedValue([]) },
    } as unknown as ReturnType<typeof getRepositories>)

    const output = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId: PROJECT })

    expect(output.success).toBe(true)
    expect(output.data).toEqual(expect.objectContaining({ chatCount: 4, fileCount: 9, memoryCount: 31 }))
    for (const repo of [chats, files, memories]) {
      expect(repo.count).toHaveBeenCalledWith({ projectId: PROJECT })
      expect(repo.findAll).not.toHaveBeenCalled()
    }
  })
})
