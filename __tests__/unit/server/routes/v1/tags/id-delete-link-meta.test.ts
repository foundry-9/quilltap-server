/**
 * DELETE /api/v1/tags/[id] takes the tag off every stored file's link meta
 * and reads and writes no `files` row (refactor 4.17 Phase 8 part 2: a
 * file's tags are its link's meta). GET counts the live links that carry it.
 *
 * The middleware is replaced with a pass-through that hands the handler the
 * repository stand-ins below.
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

const TAG_ID = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f';
const OTHER_TAG = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

const mockRepos = {
  tags: { findById: jest.fn(), delete: jest.fn(async () => true) },
  characters: { findAll: jest.fn(async () => []), update: jest.fn(), removeTagFromAll: jest.fn(async () => 2) },
  chats: { findAll: jest.fn(async () => []), update: jest.fn() },
  connections: { findAll: jest.fn(async () => []), update: jest.fn() },
  imageProfiles: { findAll: jest.fn(async () => []), update: jest.fn() },
  embeddingProfiles: { findAll: jest.fn(async () => []), update: jest.fn() },
  files: { findAll: jest.fn(), update: jest.fn(async () => null) },
  docMountLinkMeta: { findByTag: jest.fn(), removeTag: jest.fn(async () => true) },
};

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, context: { params: Promise<any> }) =>
      handler(req, { user: { id: 'user-1' }, repos: mockRepos }, await context.params),
  exists: (value: unknown) => value != null,
}));

import { DELETE, GET } from '@/server/routes/v1/tags/[id]/route';

beforeEach(() => {
  jest.clearAllMocks();
  mockRepos.tags.findById.mockResolvedValue({ id: TAG_ID, name: 'Harbour' });
  // The live links whose meta carries the tag (a link written after part 2
  // has no row; one written before has meta from the backfill).
  mockRepos.docMountLinkMeta.findByTag.mockResolvedValue([{ linkId: 'link-a' }, { linkId: 'link-b' }]);
});

const call = (handler: typeof DELETE | typeof GET) => handler(
  { url: `http://localhost/api/v1/tags/${TAG_ID}` } as never,
  { params: Promise.resolve({ id: TAG_ID }) },
);

describe('DELETE /api/v1/tags/[id] — link meta (refactor 4.17 Phase 8 part 2)', () => {
  it('removes the tag from the meta of every link that carries it, and touches no row', async () => {
    const res = await call(DELETE);

    expect(res.status).toBe(200);
    expect(mockRepos.docMountLinkMeta.findByTag).toHaveBeenCalledWith(TAG_ID);
    expect(mockRepos.docMountLinkMeta.removeTag).toHaveBeenCalledWith('link-a', TAG_ID);
    expect(mockRepos.docMountLinkMeta.removeTag).toHaveBeenCalledWith('link-b', TAG_ID);
    expect(mockRepos.docMountLinkMeta.removeTag).toHaveBeenCalledTimes(2);
    expect(mockRepos.files.findAll).not.toHaveBeenCalled();
    expect(mockRepos.files.update).not.toHaveBeenCalled();
    expect(mockRepos.tags.delete).toHaveBeenCalledWith(TAG_ID);
  });

  it('touches no link meta when no file carries the tag', async () => {
    mockRepos.docMountLinkMeta.findByTag.mockResolvedValue([]);

    await call(DELETE);

    expect(mockRepos.docMountLinkMeta.removeTag).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/v1/tags/[id] — characters (#911)', () => {
  it('takes the tag off every character through the one bulk door, then deletes the tag', async () => {
    const res = await call(DELETE);

    expect(res.status).toBe(200);
    expect(mockRepos.characters.removeTagFromAll).toHaveBeenCalledTimes(1);
    expect(mockRepos.characters.removeTagFromAll).toHaveBeenCalledWith(TAG_ID);
    // `update` refuses an archived character, which stopped the delete half done.
    expect(mockRepos.characters.update).not.toHaveBeenCalled();
    expect(mockRepos.tags.delete).toHaveBeenCalledWith(TAG_ID);
  });
});

describe('GET /api/v1/tags/[id] — file usage from link meta', () => {
  it('counts the live links whose meta carries the tag', async () => {
    const res = await call(GET);
    const body = await res.json();

    expect(body.tag._count.fileTags).toBe(2);
    expect(body.tag.totalUsage).toBe(2);
    expect(mockRepos.files.findAll).not.toHaveBeenCalled();
  });
});
