import { beforeEach, describe, expect, it, jest } from '@jest/globals';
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

const mockFindAllRaw = jest.fn();

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({
    characters: { findAllRaw: mockFindAllRaw },
  })),
}));

describe('files item delete action', () => {
  let handleDeleteFile: typeof import('@/app/api/v1/files/[id]/actions/delete').handleDeleteFile;
  let ctx: any;
  let storage: { deleteFile: jest.Mock };
  let getFileAssociations: jest.Mock;

  function makeRequest(url = 'https://localhost:3000/api/v1/files/file-1'): NextRequest {
    return { nextUrl: new URL(url) } as unknown as NextRequest;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockFindAllRaw.mockResolvedValue([] as never);

    ctx = {
      user: { id: 'user-1' },
      repos: {
        files: {
          findById: jest.fn().mockResolvedValue({
            id: 'file-1',
            mimeType: 'text/plain',
            linkedTo: [],
            storageKey: null,
          }),
          delete: jest.fn().mockResolvedValue(true),
        },
      },
    };
    // The route finds the row by its id or by the link id a reference holds
    // (4.17); here both answer through the row mock the cases configure.
    ctx.repos.files.findByIdOrMountLinkId = jest.fn((id: string) => ctx.repos.files.findById(id));
    ctx.repos.docMountLinkAliases = {
      findLegacyFileIdsByLinkId: jest.fn().mockResolvedValue([]),
      findLinkIdByLegacyFileId: jest.fn().mockResolvedValue(null),
    };
    // The row's link (`linkIdForFileRow`): found through its mount-blob key's
    // content; a row with no key has none.
    ctx.repos.docMountBlobs = { findById: jest.fn().mockResolvedValue({ id: 'blob-1', fileId: 'content-1' }) };
    ctx.repos.docMountFileLinks = {
      findByFileId: jest.fn().mockResolvedValue([{ id: 'link-1', mountPointId: 'mp-1', relativePath: 'notes.txt' }]),
      removeSubjects: jest.fn().mockResolvedValue(1),
    };
    ctx.repos.docMountLinkMeta = { findSubjectsByLinkIds: jest.fn().mockResolvedValue(new Map()) };

    jest.isolateModules(() => {
      handleDeleteFile = require('@/app/api/v1/files/[id]/actions/delete').handleDeleteFile;
      storage = require('@/lib/file-storage/manager').fileStorageManager;
      getFileAssociations = require('@/lib/files/get-file-associations').getFileAssociations;
    });
  });

  describe("the association check reads the link's subjects (refactor 4.17 §5.8)", () => {
    const linkedRow = () => ({
      id: 'file-1',
      mountLinkId: 'link-1',
      mimeType: 'text/plain',
      linkedTo: [],
      storageKey: 'mount-blob:mp-1:blob-1',
    });

    it('answers FILE_HAS_ASSOCIATIONS from the subjects, though the row records none', async () => {
      ctx.repos.files.findById.mockResolvedValue(linkedRow());
      ctx.repos.docMountLinkMeta.findSubjectsByLinkIds.mockResolvedValue(new Map([['link-1', ['msg-1']]]));
      const associations = { characters: [], messages: [{ chatId: 'chat-1', chatName: 'Tea', messageId: 'msg-1' }] };
      getFileAssociations.mockResolvedValue(associations as never);

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations });
      expect(ctx.repos.docMountLinkMeta.findSubjectsByLinkIds).toHaveBeenCalledWith(['link-1']);
      expect(getFileAssociations).toHaveBeenCalledWith(expect.arrayContaining(['file-1', 'link-1']), ctx.repos, {});
      expect(ctx.repos.files.delete).not.toHaveBeenCalled();
      expect(ctx.repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled();
    });

    it('skips the check when the link has no subjects, whatever the row says', async () => {
      ctx.repos.files.findById.mockResolvedValue({ ...linkedRow(), linkedTo: ['msg-stale'] });

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');

      expect(response.status).toBe(200);
      expect(getFileAssociations).not.toHaveBeenCalled();
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('file-1');
    });

    it('removes stale subjects (and the row linkedTo) before deleting', async () => {
      ctx.repos.files.findById.mockResolvedValue(linkedRow());
      ctx.repos.files.update = jest.fn().mockResolvedValue(null);
      ctx.repos.docMountLinkMeta.findSubjectsByLinkIds.mockResolvedValue(new Map([['link-1', ['chat-gone']]]));
      getFileAssociations.mockResolvedValue({ characters: [], messages: [] } as never);

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');

      expect(response.status).toBe(200);
      expect(ctx.repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1');
      expect(ctx.repos.files.update).toHaveBeenCalledWith('file-1', { linkedTo: [] });
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('file-1');
    });

    it('dissociate=true clears the subjects through the links repository', async () => {
      ctx.repos.files.findById.mockResolvedValue(linkedRow());
      ctx.repos.files.update = jest.fn().mockResolvedValue(null);
      ctx.repos.docMountLinkMeta.findSubjectsByLinkIds.mockResolvedValue(new Map([['link-1', ['msg-1']]]));
      ctx.repos.chats = { findAll: jest.fn().mockResolvedValue([]) };
      ctx.repos.characters = {
        findByDefaultImageId: jest.fn().mockResolvedValue([]),
        findByAvatarOverrideImageId: jest.fn().mockResolvedValue([]),
      };

      const response = await handleDeleteFile(
        makeRequest('https://localhost:3000/api/v1/files/file-1?dissociate=true'),
        ctx,
        'file-1'
      );

      expect(response.status).toBe(200);
      expect(getFileAssociations).not.toHaveBeenCalled();
      expect(ctx.repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-1');
      expect(ctx.repos.files.update).toHaveBeenCalledWith('file-1', { linkedTo: [] });
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('file-1');
    });

    it("falls back to the row's own linkedTo for a row no link holds", async () => {
      ctx.repos.files.findById.mockResolvedValue({
        id: 'file-1',
        mimeType: 'text/plain',
        linkedTo: ['msg-1'],
        storageKey: null,
      });
      const associations = { characters: [], messages: [{ chatId: 'chat-1', chatName: 'Tea', messageId: 'msg-1' }] };
      getFileAssociations.mockResolvedValue(associations as never);

      const response = await handleDeleteFile(makeRequest(), ctx, 'file-1');

      expect(response.status).toBe(400);
      expect(ctx.repos.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled();
      expect(getFileAssociations).toHaveBeenCalledWith(['file-1'], ctx.repos, { subjects: ['msg-1'] });
    });
  });

  describe('held archive bundles (character-archive spec §4.2a)', () => {
    function setArchiveFile() {
      ctx.repos.files.findById.mockResolvedValue({
        id: 'file-1',
        mimeType: 'application/octet-stream',
        category: 'ARCHIVE',
        linkedTo: [],
        storageKey: null,
      });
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

  describe('a row written before 4.17, named by its alias link (#599)', () => {
    it('finds the row through the alias and deletes that row and its bytes, and nothing else', async () => {
      const legacyRow = { id: 'row-old', mountLinkId: null, mimeType: 'text/plain', linkedTo: [], storageKey: 'mount-blob:mp-1:blob-old' };
      ctx.repos.files.findById.mockImplementation(async (id: string) => (id === 'row-old' ? legacyRow : null));
      ctx.repos.docMountLinkAliases.findLegacyFileIdsByLinkId.mockImplementation(async (linkId: string) =>
        linkId === 'link-old' ? ['row-old'] : []);

      const response = await handleDeleteFile(makeRequest('https://localhost:3000/api/v1/files/link-old'), ctx, 'link-old');

      expect(response.status).toBe(200);
      expect(storage.deleteFile).toHaveBeenCalledTimes(1);
      expect(storage.deleteFile).toHaveBeenCalledWith(legacyRow);
      expect(ctx.repos.files.delete).toHaveBeenCalledTimes(1);
      expect(ctx.repos.files.delete).toHaveBeenCalledWith('row-old');
    });

    it('answers 404 for a link no row stands behind', async () => {
      ctx.repos.files.findById.mockResolvedValue(null);
      const response = await handleDeleteFile(makeRequest('https://localhost:3000/api/v1/files/link-none'), ctx, 'link-none');
      expect(response.status).toBe(404);
      expect(ctx.repos.files.delete).not.toHaveBeenCalled();
    });
  });
});
