/**
 * `project_info get_info` counts a project's chats and memories with one
 * COUNT each (every table indexes `projectId`), never by loading every chat
 * and memory in the instance — memories with their embeddings — and filtering
 * in JS. Its files are what is filed under the project (refactor 4.17 Phase 8:
 * its rows and the link meta in its own store, `findProjectFileStats`, tested
 * in `project-file-stats.test.ts`).
 */

import { executeProjectInfoTool } from '@/lib/tools/handlers/project-info-handler'
import { getRepositories } from '@/lib/repositories/factory'
import { findProjectFileStats } from '@/lib/projects/project-file-stats'

jest.mock('@/lib/projects/project-file-stats', () => ({ findProjectFileStats: jest.fn() }))

const PROJECT = 'project-1'

function countRepo(n: number) {
  return { count: jest.fn().mockResolvedValue(n), findAll: jest.fn().mockResolvedValue([]) }
}

function wireRepos() {
  const repos = {
    projects: {
      findById: jest.fn().mockResolvedValue({
        id: PROJECT, name: 'The Estate', description: null, allowAnyCharacter: true,
        characterRoster: [], officialMountPointId: null,
      }),
    },
    characters: { findById: jest.fn() },
    chats: countRepo(4),
    memories: countRepo(31),
    projectDocMountLinks: { findByProjectId: jest.fn().mockResolvedValue([]) },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
  return repos
}

describe('project_info get_info — counts', () => {
  beforeEach(() => {
    jest.mocked(findProjectFileStats).mockReset()
  })

  it('counts chats and memories by projectId in SQL, and the files filed under the project', async () => {
    jest.mocked(findProjectFileStats).mockResolvedValue(new Map([[PROJECT, { count: 9, lastFileActivity: new Date() }]]))
    const repos = wireRepos()

    const output = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId: PROJECT })

    expect(output.success).toBe(true)
    expect(output.data).toEqual(expect.objectContaining({ chatCount: 4, fileCount: 9, memoryCount: 31 }))
    for (const repo of [repos.chats, repos.memories]) {
      expect(repo.count).toHaveBeenCalledWith({ projectId: PROJECT })
      expect(repo.findAll).not.toHaveBeenCalled()
    }
    expect(findProjectFileStats).toHaveBeenCalledWith([PROJECT], repos)
  })

  it('counts no files for a project with none filed', async () => {
    jest.mocked(findProjectFileStats).mockResolvedValue(new Map([[PROJECT, { count: 0, lastFileActivity: null }]]))
    wireRepos()

    const output = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId: PROJECT })

    expect(output.success).toBe(true)
    expect(output.data).toEqual(expect.objectContaining({ fileCount: 0 }))
  })
})
