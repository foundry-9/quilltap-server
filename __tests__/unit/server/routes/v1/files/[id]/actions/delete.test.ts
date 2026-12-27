/**
 * `DELETE /api/v1/files/[id]` (refactor 4.17 file identity spec §5.8, Phases
 * 9 and 11): a stored file is deleted by its link (or an old `files.id`
 * through its alias) through `deleteStoredFile`; a file in use answers
 * `FILE_HAS_ASSOCIATIONS` unless `dissociate=true` (or `force`). An id that
 * names no link may be an archive bundle's, deleted with its sidecar, held
 * while an archived character points at it unless `force=true`.
 */


jest.mock('@/lib/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    child: jest.fn(function () {
      return this;
    }),
  },
}));

jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}));

jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(),
}));

jest.mock('@/lib/characters/archive-bundles', () => ({
  ...jest.requireActual('@/lib/characters/archive-bundles'),
  readArchiveSidecar: jest.fn(),
  archiveBundleExistsSync: jest.fn(),
  deleteArchiveBundle: jest.fn(),
}));

const mockFindAllRaw = jest.fn();

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({
    characters: { findAllRaw: mockFindAllRaw },
  })),
}));

import { handleDeleteFile } from '@/server/routes/v1/files/[id]/actions/delete';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { archiveBundleExistsSync, deleteArchiveBundle, readArchiveSidecar } from '@/lib/characters/archive-bundles';

const mockDeleteStoredFile = deleteStoredFile as jest.MockedFunction<typeof deleteStoredFile>;
const mockResolve = resolveStoredFile as jest.MockedFunction<typeof resolveStoredFile>;
const mockSidecar = readArchiveSidecar as jest.MockedFunction<typeof readArchiveSidecar>;
const mockBundleExists = archiveBundleExistsSync as jest.MockedFunction<typeof archiveBundleExistsSync>;
const mockDeleteBundle = deleteArchiveBundle as jest.MockedFunction<typeof deleteArchiveBundle>;

const ARCHIVE_ID = '00000000-0000-4000-8000-0000000000a1';

function makeRequest(url = 'https://localhost:3000/api/v1/files/file-1'): Request {
  return { url } as unknown as Request;
}

const DELETED = {
  status: 'deleted' as const,
  linkId: 'link-1',
  mountPointId: 'mp-1',
  relativePath: 'notes.txt',
  rowsDeleted: 0,
  dissociated: false,
};

describe('files item delete action', () => {
  let ctx: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockFindAllRaw.mockResolvedValue([] as never);
    mockResolve.mockResolvedValue(null);
    mockDeleteStoredFile.mockResolvedValue(DELETED);
    mockSidecar.mockResolvedValue(null);
    mockBundleExists.mockReturnValue(false);
    mockDeleteBundle.mockResolvedValue(true);
    ctx = { user: { id: 'user-1' }, repos: {} };
  });

  describe('a stored file goes through deleteStoredFile, by its link', () => {
    it('deletes a link, resolving from text so an old id finds its alias', async () => {
      mockResolve.mockResolvedValue({ linkId: 'link-1', link: {} as never, via: 'link' });

      const response = await handleDeleteFile(makeRequest('https://localhost:3000/api/v1/files/link-1'), ctx, 'link-1');

      expect(response.status).toBe(200);
      expect(mockResolve).toHaveBeenCalledWith('link-1', ctx.repos, { fromText: true });
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-1', { dissociate: false, watchRemoval: expect.any(Function) }, ctx.repos);
      expect(mockDeleteBundle).not.toHaveBeenCalled();
    });

    it("deletes an alias's link when handed an old files.id", async () => {
      mockResolve.mockResolvedValue({ linkId: 'link-9', link: {} as never, via: 'alias' });

      const response = await handleDeleteFile(makeRequest(), ctx, 'row-1');

      expect(response.status).toBe(200);
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-9', { dissociate: false, watchRemoval: expect.any(Function) }, ctx.repos);
    });

    it('answers FILE_HAS_ASSOCIATIONS with the uses when the door refuses', async () => {
      mockResolve.mockResolvedValue({ linkId: 'link-1', link: {} as never, via: 'link' });
      const associations = { characters: [], messages: [{ chatId: 'chat-1', chatName: 'Tea', messageId: 'msg-1' }] };
      mockDeleteStoredFile.mockResolvedValue({ status: 'in-use', linkId: 'link-1', associations });

      const response = await handleDeleteFile(makeRequest(), ctx, 'link-1');
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations });
    });

    it.each([
      ['dissociate=true', 'https://localhost:3000/api/v1/files/link-1?dissociate=true'],
      ['force=true', 'https://localhost:3000/api/v1/files/link-1?force=true'],
    ])('%s asks the door to dissociate', async (_name, url) => {
      mockResolve.mockResolvedValue({ linkId: 'link-1', link: {} as never, via: 'link' });

      const response = await handleDeleteFile(makeRequest(url), ctx, 'link-1');

      expect(response.status).toBe(200);
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-1', { dissociate: true, watchRemoval: expect.any(Function) }, ctx.repos);
    });

    it('answers 404 when the link was gone before the door reached it', async () => {
      mockResolve.mockResolvedValue({ linkId: 'link-1', link: {} as never, via: 'link' });
      mockDeleteStoredFile.mockResolvedValue({ status: 'not-found' });

      const response = await handleDeleteFile(makeRequest(), ctx, 'link-1');

      expect(response.status).toBe(404);
    });

    it('answers 404 for an id that names neither a link nor a bundle', async () => {
      const response = await handleDeleteFile(makeRequest(), ctx, 'nothing');

      expect(response.status).toBe(404);
      expect(mockDeleteStoredFile).not.toHaveBeenCalled();
      expect(mockSidecar).not.toHaveBeenCalled();
      expect(mockDeleteBundle).not.toHaveBeenCalled();
    });

    it('answers 404 for a bundle-shaped id with nothing on disk', async () => {
      const response = await handleDeleteFile(makeRequest(), ctx, ARCHIVE_ID);

      expect(response.status).toBe(404);
      expect(mockDeleteBundle).not.toHaveBeenCalled();
    });
  });

  describe('archive bundles (character-archive spec §4.2a)', () => {
    function setBundle() {
      mockSidecar.mockResolvedValue({
        id: ARCHIVE_ID,
        sha256: 'b'.repeat(64),
        size: 10,
        originalFilename: 'x-character-archive.qtap',
        mimeType: 'application/octet-stream',
        createdAt: '2026-08-10T00:00:00.000Z',
        updatedAt: '2026-08-10T00:00:00.000Z',
      });
      mockBundleExists.mockReturnValue(true);
    }

    it('refuses to delete a bundle an archived character still points at', async () => {
      setBundle();
      mockFindAllRaw.mockResolvedValue([
        { id: 'char-1', name: 'Ghost', archivedAt: '2026-08-01T00:00:00Z', archiveFileId: ARCHIVE_ID },
      ] as never);

      const response = await handleDeleteFile(makeRequest(), ctx, ARCHIVE_ID);
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.details.code).toBe('ARCHIVE_BUNDLE_HELD');
      expect(mockDeleteBundle).not.toHaveBeenCalled();
    });

    it('deletes a loose bundle no character references', async () => {
      setBundle();
      mockFindAllRaw.mockResolvedValue([
        { id: 'char-1', name: 'Ghost', archiveFileId: 'some-other-bundle' },
      ] as never);

      const response = await handleDeleteFile(makeRequest(), ctx, ARCHIVE_ID);

      expect(response.status).toBe(200);
      expect(mockDeleteBundle).toHaveBeenCalledWith(ARCHIVE_ID);
    });

    it('deletes a bundle whose sidecar is missing', async () => {
      mockBundleExists.mockReturnValue(true);

      const response = await handleDeleteFile(makeRequest(), ctx, ARCHIVE_ID);

      expect(response.status).toBe(200);
      expect(mockDeleteBundle).toHaveBeenCalledWith(ARCHIVE_ID);
    });

    it('force=true overrides the hold', async () => {
      setBundle();
      mockFindAllRaw.mockResolvedValue([
        { id: 'char-1', name: 'Ghost', archiveFileId: ARCHIVE_ID },
      ] as never);

      const response = await handleDeleteFile(
        makeRequest(`https://localhost:3000/api/v1/files/${ARCHIVE_ID}?force=true`),
        ctx,
        ARCHIVE_ID
      );

      expect(response.status).toBe(200);
      expect(mockDeleteBundle).toHaveBeenCalledWith(ARCHIVE_ID);
      expect(mockFindAllRaw).not.toHaveBeenCalled();
    });
  });
});
