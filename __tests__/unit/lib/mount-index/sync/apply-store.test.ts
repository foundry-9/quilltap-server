import {
  StoreRaceError,
  writeStoreFile,
  readStoreBytes,
  applyStoreAction,
} from '@/lib/mount-index/sync/apply-store';
import { sha256OfString, sha256OfBuffer } from '@/lib/utils/sha256';
import type { SyncAction } from '@/lib/mount-index/sync/types';

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn());
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderRows: jest.fn(), assertRoomToSave: jest.fn() }));
jest.mock('@/lib/mount-index/database-store', () => ({ deleteDatabaseFolder: jest.fn() }));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({ emitDocumentWritten: jest.fn() }));
jest.mock('@/lib/mount-index/store-file', () => ({ extractBlobText: jest.fn() }));

const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;
const ensureFolderPath = jest.requireMock('@/lib/mount-index/folder-paths').ensureFolderRows as jest.Mock;
const deleteDatabaseFolder = jest.requireMock('@/lib/mount-index/database-store').deleteDatabaseFolder as jest.Mock;
const reindex = jest.requireMock('@/lib/mount-index/post-write-reindex').reindexAfterDatabaseWrite as jest.Mock;
const emitWritten = jest.requireMock('@/lib/mount-index/db-store-events').emitDocumentWritten as jest.Mock;
const extractBlobText = jest.requireMock('@/lib/mount-index/store-file').extractBlobText as jest.Mock;

const MP = 'mp-1';

describe('apply-store', () => {
  let links: Record<string, jest.Mock>;
  let docs: Record<string, jest.Mock>;
  let blobs: Record<string, jest.Mock>;

  beforeEach(() => {
    jest.clearAllMocks();
    links = {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      findById: jest.fn(),
      linkDocumentContent: jest.fn().mockResolvedValue(undefined),
      linkBlobContent: jest.fn().mockResolvedValue({ link: { id: 'link-1', sha256: 'sha-stored' }, blobId: 'blob-1', retiredSiblings: [] }),
      setLinkTimestamps: jest.fn().mockResolvedValue(undefined),
      deleteWithGC: jest.fn().mockResolvedValue({ fileId: 'f1', fileGC: true }),
    };
    docs = { findByFileId: jest.fn().mockResolvedValue(null) };
    blobs = {
      readDataByFileId: jest.fn().mockResolvedValue(null),
      findByFileId: jest.fn(),
      updateDescription: jest.fn().mockResolvedValue({ id: 'blob-1' }),
    };
    ensureFolderPath.mockResolvedValue('folder-id');
    extractBlobText.mockResolvedValue(true);
    getRepositoriesMock.mockReturnValue({
      docMountFileLinks: links,
      docMountDocuments: docs,
      docMountBlobs: blobs,
    });
  });

  describe('StoreRaceError', () => {
    it('names the path and truncates both shas', () => {
      const err = new StoreRaceError('a.md', 'a'.repeat(64), undefined);
      expect(err.name).toBe('StoreRaceError');
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain('a.md changed in the store');
      expect(err.message).toContain(`expected sha ${'a'.repeat(12)}…`);
      expect(err.message).toContain('found none…');
    });
  });

  describe('writeStoreFile', () => {
    it('writes native text as a document, with folder ensured and reindex + event', async () => {
      const bytes = Buffer.from('héllo', 'utf-8');
      const sha = await writeStoreFile(MP, 'lore/a.md', bytes, {
        lastModified: '2026-01-01T00:00:00.000Z',
        createdAt: null,
      });

      expect(ensureFolderPath).toHaveBeenCalledWith(MP, 'lore');
      expect(sha).toBe(sha256OfString('héllo'));
      expect(links.linkDocumentContent).toHaveBeenCalledWith({
        mountPointId: MP,
        relativePath: 'lore/a.md',
        fileName: 'a.md',
        folderId: 'folder-id',
        fileType: 'markdown',
        content: 'héllo',
        contentSha256: sha,
        plainTextLength: 5,
        fileSizeBytes: bytes.length,
        lastModified: '2026-01-01T00:00:00.000Z',
        createdAt: undefined,
      });
      expect(links.linkBlobContent).not.toHaveBeenCalled();
      expect(reindex).toHaveBeenCalledWith(MP, 'lore/a.md');
      expect(emitWritten).toHaveBeenCalledWith({ mountPointId: MP, relativePath: 'lore/a.md' });
    });

    it('does not ensure a folder for a root-level file and passes createdAt through', async () => {
      await writeStoreFile(MP, 'root.txt', Buffer.from('x'), { createdAt: '2025-05-05T00:00:00.000Z' });
      expect(ensureFolderPath).not.toHaveBeenCalled();
      expect(links.linkDocumentContent).toHaveBeenCalledWith(
        expect.objectContaining({ folderId: null, fileType: 'txt', createdAt: '2025-05-05T00:00:00.000Z' })
      );
    });

    it('writes a bitmap verbatim as a blob (no transcoding), skips reindex, and returns the stored sha', async () => {
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const sha = await writeStoreFile(MP, 'img/pic.PNG', bytes, {});

      expect(sha).toBe('sha-stored');
      const arg = links.linkBlobContent.mock.calls[0][0];
      expect(arg).toMatchObject({
        mountPointId: MP,
        relativePath: 'img/pic.PNG',
        fileName: 'pic.PNG',
        fileType: 'blob',
        originalFileName: 'pic.PNG',
        sha256: sha256OfBuffer(bytes),
        data: bytes,
      });
      expect(arg.originalMimeType).toBe(arg.storedMimeType);
      expect(arg).not.toHaveProperty('description');
      // The blob writer converts images to WebP, and renames them, unless it is
      // told not to. A mirror must say so, or `pic.PNG` lands as `pic.webp`
      // with another sha and every later run pushes `pic.PNG` again.
      expect(arg.normalizeImages).toBe(false);
      expect(links.linkDocumentContent).not.toHaveBeenCalled();
      expect(extractBlobText).not.toHaveBeenCalled();
      expect(reindex).not.toHaveBeenCalled();
      expect(emitWritten).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['doc.pdf', 'pdf'],
      ['doc.docx', 'docx'],
    ])('treats %s as %s, extracts its text from the new bytes and reindexes it', async (file, type) => {
      const bytes = Buffer.from('bin');
      await writeStoreFile(MP, file, bytes, {});
      expect(links.linkBlobContent).toHaveBeenCalledWith(expect.objectContaining({ fileType: type }));
      // New bytes retire the text extracted from the old ones; nothing else
      // extracts it again before the next restart.
      expect(extractBlobText).toHaveBeenCalledWith({
        blobId: 'blob-1', linkId: 'link-1', relativePath: file, data: bytes, mountPointId: MP, hardLinks: [],
      });
      expect(reindex).toHaveBeenCalledWith(MP, file);
    });

    it('does not chunk a PDF that yields no text', async () => {
      extractBlobText.mockResolvedValue(false);
      await writeStoreFile(MP, 'scan.pdf', Buffer.from('bin'), {});
      expect(reindex).not.toHaveBeenCalled();
    });

    it('keeps a text file that is not valid UTF-8 whole, as a blob', async () => {
      // Latin-1 "café": decoding it as UTF-8 replaces the é, the store would
      // hold other bytes than the disk, and the two sides would never agree.
      const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      await writeStoreFile(MP, 'notes/menu.txt', latin1, {});
      expect(links.linkDocumentContent).not.toHaveBeenCalled();
      expect(links.linkBlobContent).toHaveBeenCalledWith(
        expect.objectContaining({ relativePath: 'notes/menu.txt', data: latin1, normalizeImages: false }),
      );
    });

    it('takes the stored sha from the write, and reads nothing again', async () => {
      expect(await writeStoreFile(MP, 'a.bin', Buffer.from('x'), {})).toBe('sha-stored');
      expect(links.findByMountPointAndPath).not.toHaveBeenCalled();
    });
  });

  describe('readStoreBytes', () => {
    it('returns null when there is no link', async () => {
      expect(await readStoreBytes(MP, 'a.md')).toBeNull();
      expect(docs.findByFileId).not.toHaveBeenCalled();
    });

    it('returns document text as UTF-8 bytes', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ fileId: 'f1' });
      docs.findByFileId.mockResolvedValue({ content: 'héllo' });
      const bytes = await readStoreBytes(MP, 'a.md');
      expect(bytes!.toString('utf-8')).toBe('héllo');
      expect(docs.findByFileId).toHaveBeenCalledWith('f1');
    });

    it('falls back to the blob data', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ fileId: 'f2' });
      const data = Buffer.from([1, 2, 3]);
      blobs.readDataByFileId.mockResolvedValue(data);
      expect(await readStoreBytes(MP, 'a.png')).toBe(data);
    });

    it('returns null when neither a document nor blob data exists', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ fileId: 'f3' });
      blobs.readDataByFileId.mockResolvedValue(undefined);
      expect(await readStoreBytes(MP, 'a.png')).toBeNull();
    });
  });

  describe('applyStoreAction', () => {
    const act = (over: Partial<SyncAction>): SyncAction => ({
      kind: 'create', side: 'store', relativePath: 'a.md', entryKind: 'file', ...over,
    });

    it('mkdir ensures the folder path', async () => {
      await applyStoreAction(MP, act({ kind: 'mkdir', relativePath: 'x/y', entryKind: 'folder' }), null);
      expect(ensureFolderPath).toHaveBeenCalledWith(MP, 'x/y');
    });

    it('create/modify without bytes throws', async () => {
      await expect(applyStoreAction(MP, act({}), null)).rejects.toThrow('No bytes supplied for create a.md');
      await expect(applyStoreAction(MP, act({ kind: 'modify' }), null)).rejects.toThrow(/modify a\.md/);
    });

    it('create succeeds when nothing is at the path and nothing was expected', async () => {
      await applyStoreAction(MP, act({ lastModified: 'LM', createdAt: 'CA' }), Buffer.from('hi'));
      expect(links.linkDocumentContent).toHaveBeenCalledWith(
        expect.objectContaining({ relativePath: 'a.md', lastModified: 'LM', createdAt: 'CA' })
      );
    });

    it('create raises StoreRaceError when something appeared at the path', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ sha256: 'surprise' });
      await expect(applyStoreAction(MP, act({}), Buffer.from('hi'))).rejects.toBeInstanceOf(StoreRaceError);
      expect(links.linkDocumentContent).not.toHaveBeenCalled();
    });

    it('modify succeeds when the sha matches the planner’s expectation', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ sha256: 'same' });
      await applyStoreAction(MP, act({ kind: 'modify', expectedStoreSha256: 'same' }), Buffer.from('new'));
      expect(links.linkDocumentContent).toHaveBeenCalledTimes(1);
    });

    it('modify raises StoreRaceError when the sha changed, or the file vanished', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ sha256: 'other' });
      await expect(
        applyStoreAction(MP, act({ kind: 'modify', expectedStoreSha256: 'same' }), Buffer.from('new'))
      ).rejects.toThrow(/changed in the store/);

      links.findByMountPointAndPath.mockResolvedValue(null);
      await expect(
        applyStoreAction(MP, act({ kind: 'modify', expectedStoreSha256: 'same' }), Buffer.from('new'))
      ).rejects.toBeInstanceOf(StoreRaceError);
      expect(links.linkDocumentContent).not.toHaveBeenCalled();
    });

    it('touch sets timestamps, mapping null createdAt to undefined', async () => {
      await applyStoreAction(MP, act({ kind: 'touch', linkId: 'l1', lastModified: 'LM', createdAt: null }), null);
      expect(links.setLinkTimestamps).toHaveBeenCalledWith('l1', { lastModified: 'LM', createdAt: undefined });
    });

    it('touch without a linkId throws', async () => {
      await expect(applyStoreAction(MP, act({ kind: 'touch' }), null)).rejects.toThrow('No link to touch at a.md');
    });

    it('describe by linkId writes the caption with the link it was given', async () => {
      links.findById.mockResolvedValue({ id: 'l1', fileId: 'f1' });
      blobs.findByFileId.mockResolvedValue({ id: 'blob-1' });
      await applyStoreAction(MP, act({ kind: 'describe', linkId: 'l1', description: 'cap' }), null);
      expect(blobs.updateDescription).toHaveBeenCalledWith('blob-1', 'cap', 'l1', expect.any(Function));
    });

    it('describe without linkId resolves by path and clears on undefined description', async () => {
      links.findByMountPointAndPath.mockResolvedValue({ id: 'l9', fileId: 'f9' });
      blobs.findByFileId.mockResolvedValue({ id: 'blob-9' });
      await applyStoreAction(MP, act({ kind: 'describe' }), null);
      expect(links.findById).not.toHaveBeenCalled();
      expect(blobs.updateDescription).toHaveBeenCalledWith('blob-9', '', 'l9', expect.any(Function));
    });

    it('describe throws when the link or the blob row is missing', async () => {
      await expect(applyStoreAction(MP, act({ kind: 'describe' }), null)).rejects.toThrow('No link to describe at a.md');

      links.findByMountPointAndPath.mockResolvedValue({ id: 'l9', fileId: 'f9' });
      blobs.findByFileId.mockResolvedValue(null);
      await expect(applyStoreAction(MP, act({ kind: 'describe' }), null)).rejects.toThrow(/No blob row behind a\.md/);
      expect(blobs.updateDescription).not.toHaveBeenCalled();
    });

    it('delete garbage-collects the link; without a linkId it throws', async () => {
      const expectedStoreLink = { fileId: 'f1', descriptionUpdatedAt: null };
      await applyStoreAction(MP, act({ kind: 'delete', linkId: 'l1', expectedStoreLink }), null);
      expect(links.deleteWithGC).toHaveBeenCalledWith('l1', undefined, {
        onlyIf: { fileId: 'f1', descriptionUpdatedAt: null, mountPointId: MP, relativePath: 'a.md' },
      });
      await expect(applyStoreAction(MP, act({ kind: 'delete' }), null)).rejects.toThrow('No link to delete at a.md');
    });

    it('delete raises StoreRaceError when the link is not as the walk saw it, and closes no open document', async () => {
      links.deleteWithGC.mockResolvedValue({ fileId: null, fileGC: false, changed: true });
      const afterwards = jest.fn();
      await expect(applyStoreAction(
        MP,
        act({ kind: 'delete', linkId: 'l1', expectedStoreLink: { fileId: 'f1', descriptionUpdatedAt: null } }),
        null,
        { watchRemoval: async () => afterwards },
      )).rejects.toThrow('a.md changed in the store while the sync was running. It was left as it is');
      expect(afterwards).not.toHaveBeenCalled();
    });

    it('delete without what the walk saw deletes nothing', async () => {
      await expect(applyStoreAction(MP, act({ kind: 'delete', linkId: 'l1' }), null)).rejects.toThrow('No link to delete at a.md');
      expect(links.deleteWithGC).not.toHaveBeenCalled();
    });

    it('describe and touch raise StoreRaceError when the caption or the content is another', async () => {
      links.findById.mockResolvedValue({ id: 'l1', fileId: 'f1', relativePath: 'a.png', description: 'theirs' });
      blobs.findByFileId.mockResolvedValue({ id: 'blob-1' });
      await expect(applyStoreAction(MP, act({ kind: 'describe', relativePath: 'a.png', linkId: 'l1', description: 'cap' }), null))
        .rejects.toBeInstanceOf(StoreRaceError);
      expect(blobs.updateDescription).not.toHaveBeenCalled();

      links.findByMountPointAndPath.mockResolvedValue({ sha256: 'other' });
      await expect(applyStoreAction(MP, act({ kind: 'touch', linkId: 'l1', expectedStoreSha256: 'same' }), null))
        .rejects.toBeInstanceOf(StoreRaceError);
      expect(links.setLinkTimestamps).not.toHaveBeenCalled();
    });

    it('rmdir removes the database folder', async () => {
      await applyStoreAction(MP, act({ kind: 'rmdir', relativePath: 'old', entryKind: 'folder' }), null);
      expect(deleteDatabaseFolder).toHaveBeenCalledWith(MP, 'old');
    });

    it('ignores kinds with no store-side behaviour', async () => {
      await applyStoreAction(MP, act({ kind: 'skip', side: null }), null);
      await applyStoreAction(MP, act({ kind: 'conflict', side: null }), null);
      expect(links.linkDocumentContent).not.toHaveBeenCalled();
      expect(links.deleteWithGC).not.toHaveBeenCalled();
    });
  });
});
