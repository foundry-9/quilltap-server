/**
 * `project_info get_info` counts a project's chats and memories with one
 * COUNT each (every table indexes `projectId`), never by loading every chat
 * and memory in the instance — memories with their embeddings — and filtering
 * in JS. It gives no count of the files filed under the project, since that one
 * (`findProjectFileStats`) is the person's and counts files closed to characters.
 * The store's own counts are tested in
 * `closed-files-in-character-reports.integration.test.ts`.
 */

import { executeProjectInfoTool, formatProjectInfoResults } from '@/lib/tools/handlers/project-info-handler'
import { getRepositories } from '@/lib/repositories/factory'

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
    characters: { findNamesByIds: jest.fn(async () => new Map()) },
    chats: countRepo(4),
    memories: countRepo(31),
    projectDocMountLinks: { findByProjectId: jest.fn().mockResolvedValue([]) },
  }
  jest.mocked(getRepositories).mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
  return repos
}

describe('project_info get_info — counts', () => {
  it('counts chats and memories by projectId in SQL, and not the files filed under the project', async () => {
    const repos = wireRepos()

    const output = await executeProjectInfoTool({ action: 'get_info' }, { userId: 'user-1', projectId: PROJECT })

    expect(output.success).toBe(true)
    expect(output.data).toEqual(expect.objectContaining({ chatCount: 4, memoryCount: 31 }))
    expect(output.data).not.toHaveProperty('fileCount')
    for (const repo of [repos.chats, repos.memories]) {
      expect(repo.count).toHaveBeenCalledWith({ projectId: PROJECT })
      expect(repo.findAll).not.toHaveBeenCalled()
    }
    expect(formatProjectInfoResults(output)).toContain('Chats: 4, Memories: 31')
    expect(formatProjectInfoResults(output)).not.toContain('Files:')
  })
})
