/**
 * DELETE /api/v1/tags/[id] takes the tag off each tagged file's link meta as
 * well as its `files` row (refactor 4.17 Phase 7). The link is the one each
 * row resolves to through `linkIdsForFileRows` (its recorded `mountLinkId`
 * while that link exists, else its alias's link); two rows naming one link
 * remove the tag from it once, and a row no link holds has nothing to mirror.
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
  characters: { findAll: jest.fn(async () => []), update: jest.fn() },
  chats: { findAll: jest.fn(async () => []), update: jest.fn() },
  connections: { findAll: jest.fn(async () => []), update: jest.fn() },
  imageProfiles: { findAll: jest.fn(async () => []), update: jest.fn() },
  embeddingProfiles: { findAll: jest.fn(async () => []), update: jest.fn() },
  files: { findAll: jest.fn(), update: jest.fn(async () => null) },
  docMountFileLinks: { findByIdsWithContent: jest.fn() },
  docMountLinkAliases: { findLinkIdsByLegacyFileIds: jest.fn() },
  docMountLinkMeta: { removeTag: jest.fn(async () => true) },
};

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler:
    (handler: (req: any, ctx: any, params: any) => Promise<any>) =>
    async (req: any, context: { params: Promise<any> }) =>
      handler(req, { user: { id: 'user-1' }, repos: mockRepos }, await context.params),
  exists: (value: unknown) => value != null,
}));

import { DELETE } from '@/app/api/v1/tags/[id]/route';

const fileRow = (id: string, tags: string[], mountLinkId: string | null) => ({ id, tags, mountLinkId });

beforeEach(() => {
  jest.clearAllMocks();
  mockRepos.tags.findById.mockResolvedValue({ id: TAG_ID, name: 'Harbour' });
  mockRepos.files.findAll.mockResolvedValue([
    fileRow('row-a', [TAG_ID], 'link-a'),
    // A second row over the same link: the tag comes off that link once.
    fileRow('row-a2', [TAG_ID, OTHER_TAG], 'link-a'),
    // A row written before 4.17 records no link; its alias names one.
    fileRow('row-b', [TAG_ID], null),
    // No link holds this one.
    fileRow('row-c', [TAG_ID], null),
    // Untagged: untouched.
    fileRow('row-d', [OTHER_TAG], 'link-d'),
  ]);
  mockRepos.docMountFileLinks.findByIdsWithContent.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id })));
  mockRepos.docMountLinkAliases.findLinkIdsByLegacyFileIds.mockImplementation(async (ids: string[]) =>
    new Map(ids.filter((id) => id === 'row-b').map((id) => [id, 'link-b'])));
});

describe('DELETE /api/v1/tags/[id] — link meta (refactor 4.17 Phase 7)', () => {
  it('removes the tag from the link meta of every tagged file, once per link', async () => {
    const res = await DELETE(
      { nextUrl: new URL(`http://localhost/api/v1/tags/${TAG_ID}`) } as never,
      { params: Promise.resolve({ id: TAG_ID }) },
    );

    expect(res.status).toBe(200);
    // The rows lose the tag as before.
    expect(mockRepos.files.update).toHaveBeenCalledWith('row-a', { tags: [] });
    expect(mockRepos.files.update).toHaveBeenCalledWith('row-a2', { tags: [OTHER_TAG] });
    expect(mockRepos.files.update).not.toHaveBeenCalledWith('row-d', expect.anything());
    // And so do their links.
    expect(mockRepos.docMountLinkMeta.removeTag).toHaveBeenCalledWith('link-a', TAG_ID);
    expect(mockRepos.docMountLinkMeta.removeTag).toHaveBeenCalledWith('link-b', TAG_ID);
    expect(mockRepos.docMountLinkMeta.removeTag).toHaveBeenCalledTimes(2);
    expect(mockRepos.docMountLinkMeta.removeTag).not.toHaveBeenCalledWith('link-d', expect.anything());
    expect(mockRepos.tags.delete).toHaveBeenCalledWith(TAG_ID);
  });

  it('touches no link meta when no file carries the tag', async () => {
    mockRepos.files.findAll.mockResolvedValue([fileRow('row-d', [OTHER_TAG], 'link-d')]);

    await DELETE(
      { nextUrl: new URL(`http://localhost/api/v1/tags/${TAG_ID}`) } as never,
      { params: Promise.resolve({ id: TAG_ID }) },
    );

    expect(mockRepos.docMountLinkMeta.removeTag).not.toHaveBeenCalled();
  });
});
