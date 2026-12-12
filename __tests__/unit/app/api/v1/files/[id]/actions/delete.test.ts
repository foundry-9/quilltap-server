/**
 * `DELETE /api/v1/files/[id]` (refactor 4.17 file identity spec §5.8, Phase
 * 9): a stored file is deleted by its link through `deleteStoredFile`, whether
 * or not a `files` row describes it; a file in use answers
 * `FILE_HAS_ASSOCIATIONS` unless `dissociate=true` (or `force`). A `files` row
 * no link holds (an archive bundle, a row whose bytes are gone) is deleted on
 * its own, with the archive hold and its own `linkedTo` for its uses.
 */

import { NextRequest } from 'next/server';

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

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: {
    deleteFile: jest.fn(),
  },
}));

jest.mock('@/lib/files/get-file-associations', () => ({
  getFileAssociations: jest.fn(),
}));

jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}));

jest.mock('@/lib/files/dissociate-stored-file', () => ({
  dissociateStoredFile: jest.fn(),
}));

jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(),
  findFileRowForId: jest.fn(),
  linkIdForFileRow: jest.fn(),
}));

const mockFindAllRaw = jest.fn();

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({
    characters: { findAllRaw: mockFindAllRaw },
  })),
}));

import { handleDeleteFile } from '@/app/api/v1/files/[id]/actions/delete';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { getFileAssociations } from '@/lib/files/get-file-associations';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { dissociateStoredFile } from '@/lib/files/dissociate-stored-file';
import { findFileRowForId, linkIdForFileRow, resolveStoredFile } from '@/lib/files/stored-file-ref';

const mockDeleteStoredFile = deleteStoredFile as jest.MockedFunction<typeof deleteStoredFile>;
const mockResolve = resolveStoredFile as jest.MockedFunction<typeof resolveStoredFile>;
const mockFindRow = findFileRowForId as jest.MockedFunction<typeof findFileRowForId>;
const mockLinkOfRow = linkIdForFileRow as jest.MockedFunction<typeof linkIdForFileRow>;
const mockAssociations = getFileAssociations as jest.MockedFunction<typeof getFileAssociations>;
const mockDissociate = dissociateStoredFile as jest.MockedFunction<typeof dissociateStoredFile>;
const storage = fileStorageManager as unknown as { deleteFile: jest.Mock };

function makeRequest(url = 'https://localhost:3000/api/v1/files/file-1'): NextRequest {
  return { url, nextUrl: new URL(url) } as unknown as NextRequest;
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
    mockFindRow.mockResolvedValue(null);
    mockLinkOfRow.mockResolvedValue(null);
    mockDeleteStoredFile.mockResolvedValue(DELETED);
    ctx = {
      user: { id: 'user-1' },
      repos: { files: { delete: jest.fn().mockResolvedValue(true as never) } },
    };
  });

  describe('a stored file goes through deleteStoredFile, by its link', () => {
    it('deletes a link no files row describes', async () => {
      mockResolve.mockResolvedValue({ linkId: 'link-1', link: {} as never, via: 'link' });

      const response = await handleDeleteFile(makeRequest('https://localhost:3000/api/v1/files/link-1'), ctx, 'link-1');

      expect(response.status).toBe(200);
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-1', { dissociate: false }, ctx.repos);
      expect(mockFindRow).not.toHaveBeenCalled();
      expect(ctx.repos.files.delete).not.toHaveBeenCalled();
      expect(storage.deleteFile).not.toHaveBeenCalled();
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
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-1', { dissociate: true }, ctx.repos);
    });

    it("deletes a row's link when handed the row's own id", async () => {
      const row = { id: 'row-1', mountLinkId: null, linkedTo: [], storageKey: 'mount-blob:mp-1:blob-1' };
      mockFindRow.mockResolvedValue(row as never);
      mockLinkOfRow.mockResolvedValue('link-9');

      const response = await handleDeleteFile(makeRequest(), ctx, 'row-1');

      expect(response.status).toBe(200);
      expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-9', { dissociate: false }, ctx.repos);
      expect(storage.deleteFile).not.toHaveBeenCalled();
    });

    it('answers 404 when the link was gone before the door reached it', async () => {
      mockResolve.mockResolvedValue({ linkId: 'link-1', link: {} as never, via: 'link' });
      mockDeleteStoredFile.mockResolvedValue({ status: 'not-found' });

      const response = await handleDeleteFile(makeRequest(), ctx, 'link-1');

      expect(response.status).toBe(404);
    });

    it('answers 404 for an id that names neither a link nor a row', async () => {
      const response = await handleDeleteFile(makeRequest(), ctx, 'nothing');

      expect(response.status).toBe(404);
      expect(mockDeleteStoredFile).not.toHaveBeenCalled();
      expect(ctx.repos.files.delete).not.toHaveBeenCalled();
    });
  });

  describe('a files row no link holds', () => {
    it("checks the row's own linkedTo and refuses while it is in use", async () => {
      mockFindRow.mockResolvedValue({ id: 'file-1', mimeType: 'text/plain', linkedTo: ['msg-1'], storageKey: null } as never);
      const associations = { characters: [], messages: [{ chatId: 'chat-1', chatName: 'Tea', messageId: 'msg-1' }] };
      mockAssociations.mockResolvedValue(associations as never);

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');

      expect(response.status).toBe(400);
      expect(mockAssociations).toHaveBeenCalledWith(['file-1'], ctx.repos, { subjects: ['msg-1'] });
      expect(ctx.repos.files.delete).not.toHaveBeenCalled();
    });

    it('dissociates by the row id and deletes the row with dissociate=true', async () => {
      mockFindRow.mockResolvedValue({
        id: 'file-1', originalFilename: 'map.webp', mimeType: 'image/webp', linkedTo: ['msg-1'], storageKey: null,
      } as never);

      const response = await handleDeleteFile(makeRequest('https://localhost:3000/api/v1/files/file-1?dissociate=true'), ctx, 'file-1');

      expect(response.status).toBe(200);
      expect(mockDissociate).toHaveBeenCalledWith(
        { linkId: null, refIds: ['file-1'], fileName: 'map.webp', subjects: ['msg-1'] },
        ctx.repos,
      );
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('file-1');
    });
  });

  describe('held archive bundles (character-archive spec §4.2a)', () => {
    function setArchiveFile() {
      mockFindRow.mockResolvedValue({
        id: 'file-1',
        mimeType: 'application/octet-stream',
        category: 'ARCHIVE',
        linkedTo: [],
        storageKey: null,
      } as never);
    }

    it('refuses to delete a bundle an archived character still points at', async () => {
      setArchiveFile();
      mockFindAllRaw.mockResolvedValue([
        { id: 'char-1', name: 'Ghost', archivedAt: '2026-08-01T00:00:00Z', archiveFileId: 'file-1' },
      ] as never);

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.details.code).toBe('ARCHIVE_BUNDLE_HELD');
      expect(ctx.repos.files.delete).not.toHaveBeenCalled();
    });

    it('deletes a loose bundle no character references', async () => {
      setArchiveFile();
      mockFindAllRaw.mockResolvedValue([
        { id: 'char-1', name: 'Ghost', archiveFileId: 'some-other-file' },
      ] as never);

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');

      expect(response.status).toBe(200);
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('file-1');
    });

    it('force=true overrides the hold', async () => {
      setArchiveFile();
      mockFindAllRaw.mockResolvedValue([
        { id: 'char-1', name: 'Ghost', archiveFileId: 'file-1' },
      ] as never);

      const response = await handleDeleteFile(
        makeRequest('https://localhost:3000/api/v1/files/file-1?force=true'),
        ctx,
        'file-1'
      );

      expect(response.status).toBe(200);
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('file-1');
    });
  });
});
