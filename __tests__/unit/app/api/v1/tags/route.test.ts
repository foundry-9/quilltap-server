/**
 * Tests for the tag list (GET /api/v1/tags): tags come back in title order,
 * ignoring capitals and a leading "The"; a tag's file count is the live
 * links whose meta carries it (refactor 4.17 Phase 8 part 2), never `files` rows.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

const mockRepos = {
  tags: { findAll: jest.fn() },
  characters: { findAll: jest.fn(async () => []) },
  chats: { findAll: jest.fn(async () => []) },
  connections: { findAll: jest.fn(async () => []) },
  imageProfiles: { findAll: jest.fn(async () => []) },
  embeddingProfiles: { findAll: jest.fn(async () => []) },
  files: { findAll: jest.fn(async () => []) },
  docMountLinkMeta: { findTagUsageCounts: jest.fn(async () => new Map<string, number>()) },
};

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
      handler(req, { user: { id: 'user-1' }, repos: mockRepos }),
}));

import { GET } from '@/app/api/v1/tags/route';

const tag = (id: string, name: string) => ({
  id,
  name,
  nameLower: name.toLowerCase(),
  quickHide: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

describe('GET /api/v1/tags', () => {
  it('files a leading "The" under its next word', async () => {
    mockRepos.tags.findAll.mockResolvedValue([
      tag('t1', 'Zeppelins'),
      tag('t2', 'The Ballroom'),
      tag('t3', 'Atrium'),
      tag('t4', 'the cellar'),
    ]);

    const res = await GET({ nextUrl: new URL('http://localhost/api/v1/tags') } as never);
    const body = await res.json();

    expect(body.tags.map((t: { name: string }) => t.name)).toEqual([
      'Atrium',
      'The Ballroom',
      'the cellar',
      'Zeppelins',
    ]);
  });

  it('counts a tag\'s files from link meta, not rows', async () => {
    mockRepos.tags.findAll.mockResolvedValue([tag('t1', 'Zeppelins'), tag('t2', 'Atrium')]);
    mockRepos.docMountLinkMeta.findTagUsageCounts.mockResolvedValueOnce(new Map([['t1', 3]]));

    const res = await GET({ nextUrl: new URL('http://localhost/api/v1/tags') } as never);
    const body = await res.json();
    const byId = new Map(body.tags.map((t: { id: string }) => [t.id, t]));

    expect((byId.get('t1') as { _count: { fileTags: number } })._count.fileTags).toBe(3);
    expect((byId.get('t2') as { _count: { fileTags: number } })._count.fileTags).toBe(0);
    expect(mockRepos.files.findAll).not.toHaveBeenCalled();
  });
});
