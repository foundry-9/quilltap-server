/**
 * A project's file count, in the project list (`GET /api/v1/projects`) and on
 * its detail (`GET /api/v1/projects/[id]`), is the count its Files card shows:
 * `findProjectFileStats` (its rows from before 4.18 and the links with meta in
 * its own store, one file once). Neither reads the `files` table itself
 * (refactor 4.17 Phase 8 part 2: a file stored since has no row).
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/projects/project-file-stats', () => ({
  findProjectFileStats: jest.fn(),
}))

const mockRepos = {
  projects: { findAll: jest.fn(), findById: jest.fn() },
  chats: { count: jest.fn(async () => 2), findByProjectId: jest.fn(async () => []) },
  characters: { findById: jest.fn(async () => null) },
  files: { findAll: jest.fn() },
}

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: unknown, ctx: unknown) => Promise<unknown>) =>
    async (req: unknown) =>
      handler(req, { user: { id: 'user-1' }, repos: mockRepos }),
  exists: (value: unknown) => value != null,
  enrichWithDefaultImage: jest.fn(async () => null),
}))

import { GET } from '@/app/api/v1/projects/route'
import { handleGetDefault } from '@/app/api/v1/projects/[id]/actions/project-crud'
import { findProjectFileStats } from '@/lib/projects/project-file-stats'

const project = (id: string, createdAt: string) => ({ id, name: id, createdAt, characterRoster: [] })

beforeEach(() => {
  jest.clearAllMocks()
  mockRepos.projects.findAll.mockResolvedValue([project('p1', '2026-12-01T00:00:00.000Z'), project('p2', '2026-12-02T00:00:00.000Z')])
  mockRepos.projects.findById.mockResolvedValue(project('p1', '2026-12-01T00:00:00.000Z'))
  jest.mocked(findProjectFileStats).mockImplementation(async (ids: readonly string[]) =>
    new Map(ids.map((id) => [id, { count: id === 'p1' ? 4 : 0, lastFileActivity: null }])))
})

describe('project file counts (refactor 4.17 Phase 8 part 2)', () => {
  it('the list counts each project\'s files as its Files card does, in one read', async () => {
    const res = (await GET({ nextUrl: new URL('http://localhost/api/v1/projects') } as never)) as Response
    const body = await res.json()

    expect(findProjectFileStats).toHaveBeenCalledTimes(1)
    expect(findProjectFileStats).toHaveBeenCalledWith(['p2', 'p1'], mockRepos)
    expect(body.projects.map((p: { id: string; _count: { files: number } }) => [p.id, p._count.files])).toEqual([['p2', 0], ['p1', 4]])
    expect(mockRepos.files.findAll).not.toHaveBeenCalled()
  })

  it('the detail counts the project\'s files the same way', async () => {
    const res = await handleGetDefault('p1', { repos: mockRepos } as never)
    const body = await res.json()

    expect(findProjectFileStats).toHaveBeenCalledWith(['p1'], mockRepos)
    expect(body.project._count.files).toBe(4)
    expect(mockRepos.files.findAll).not.toHaveBeenCalled()
  })
})
