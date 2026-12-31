jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  requireUserUploadsStore: jest.fn(),
}));

jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: jest.fn().mockResolvedValue('folder-id'),
  assertRoomInStore: jest.fn(),
}));

jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(),
}));

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(0),
}));

jest.mock('@/lib/file-storage/bridge-path-helpers', () => ({
  resolveUniqueRelativePath: jest.fn().mockImplementation(async (_mp: string, p: string) => p),
}));

// Asked of a real store in album-saves-real-store.integration.test.ts.
jest.mock('@/lib/mount-index/store-write-guard', () => ({ guardStoreWriteById: jest.fn() }));

// The store kept in the database: a free path is all there is to settle.
jest.mock('@/lib/mount-index/store-file', () => ({
  reserveNewUploadPath: jest.requireActual('@/lib/mount-index/unique-path-reservation').reserveUniquePath,
}));

jest.mock('@/lib/photos/chunk-extracted-text', () => ({
  chunkAndInsertExtractedText: jest.fn().mockResolvedValue({ chunksCreated: 1, plainTextLength: 10 }),
}));

jest.mock('@/lib/photos/photo-link-summary', () => ({
  getPhotoLinkSummaryBySha256: jest.fn(),
  readPhotoLinkSummaryBySha256: jest.fn(),
}));

jest.mock('@/lib/mount-index/document-search', () => ({
  searchDocumentChunks: jest.fn(),
}));

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
}));

// What is saved is a stored file: its link id resolves to the link holding the
// bytes, which are read from the link.
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}));

jest.mock('@/lib/files/stored-file-ref', () => ({
  resolveStoredFile: jest.fn(),
  readStoredFileBytes: jest.fn(),
}));

import {
  saveToUserGallery,
  listUserGallery,
  removeFromUserGallery,
} from '@/lib/photos/user-gallery-service';
import { requireUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { getPhotoLinkSummaryBySha256, readPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';

const mockDeleteStoredFile = deleteStoredFile as jest.MockedFunction<typeof deleteStoredFile>;

const mockGetStore = requireUserUploadsStore as jest.MockedFunction<typeof requireUserUploadsStore>;
const mockLinkSummary = getPhotoLinkSummaryBySha256 as jest.MockedFunction<typeof getPhotoLinkSummaryBySha256>;
const mockAlbumCheck = jest.mocked(readPhotoLinkSummaryBySha256);
const mockResolve = resolveStoredFile as jest.Mock;
const mockReadBytes = readStoredFileBytes as jest.Mock;

/** The link holding `baseFile`'s bytes, as the door resolves a `files.id`. */
const HELD_LINK = {
  id: 'link-file-1',
  fileId: 'content-1',
  mountPointId: 'mp-uploads',
  relativePath: 'images/kettle.webp',
  fileName: 'kettle.webp',
  originalFileName: 'kettle.png',
  originalMimeType: 'image/png',
};

function buildRepos() {
  return {
    // The picture's provenance is its link's meta (refactor 4.17 Phase 8
    // part 2).
    docMountLinkMeta: {
      findByLinkIds: jest.fn().mockResolvedValue(new Map()),
      findModerationBySha256s: jest.fn().mockResolvedValue([]),
    },
    chats: {
      findById: jest.fn(),
    },
    docMountFileLinks: {
      findByMountPointId: jest.fn().mockResolvedValue([]),
      findByIdWithContent: jest.fn(),
      linkBlobContent: jest.fn(),
      deleteWithGC: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    docMountPoints: {
      findById: jest.fn(),
      findReadable: jest.fn().mockResolvedValue([]),
      refreshStats: jest.fn().mockResolvedValue(undefined),
    },
    docMountBlobs: {
      readDataByFileId: jest.fn(),
    },
  };
}

const SHA = 'a'.repeat(64);
// The bytes the storage manager returns. Their real hash deliberately differs
// from baseFile.sha256 (the upload-time input hash) — the save path must dedup
// and record the *bytes* hash, not the FileEntry's input hash.
const BYTES = Buffer.from('imagebytes');
const BYTES_SHA = sha256OfBuffer(BYTES);

/** The meta on HELD_LINK: a generated picture's provenance, with no files row behind it. */
const baseMeta = {
  linkId: 'link-file-1',
  category: 'IMAGE' as const,
  source: 'GENERATED' as const,
  generationPrompt: 'a copper kettle',
  generationRevisedPrompt: null,
  generationModel: 'grok-image-v2',
  tags: [],
};

describe('saveToUserGallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetStore.mockResolvedValue({ mountPointId: 'mp-uploads' });
  });

  it('throws when the user-uploads mount is unprovisioned', async () => {
    mockGetStore.mockRejectedValue(new Error('Quilltap Uploads mount has not been provisioned'));
    const repos = buildRepos();

    await expect(
      saveToUserGallery({
        linkId: 'file-1',
        userId: 'user-1',
        repos: repos as any,
      })
    ).rejects.toThrow('not been provisioned');
  });

  it('rejects non-image FileEntries', async () => {
    const repos = buildRepos();
    mockResolve.mockResolvedValue({ linkId: 'link-file-1', via: 'link', link: { ...HELD_LINK, fileName: 'notes.pdf', originalFileName: 'notes.pdf', originalMimeType: 'application/pdf' } });
    repos.docMountLinkMeta.findByLinkIds.mockResolvedValue(new Map([['link-file-1', { ...baseMeta, category: 'ATTACHMENT', source: 'UPLOADED' }]]));
    await expect(
      saveToUserGallery({ linkId: 'file-1', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('not an image');
  });

  it('refuses a second save of the same image into the gallery', async () => {
    const repos = buildRepos();
    mockResolve.mockResolvedValue({ linkId: 'link-file-1', via: 'link', link: HELD_LINK });
    repos.docMountLinkMeta.findByLinkIds.mockResolvedValue(new Map([['link-file-1', baseMeta]]));
    mockReadBytes.mockResolvedValue({ bytes: BYTES });
    mockAlbumCheck.mockResolvedValue({
      count: 1,
      linkers: [{
        linkId: 'link-existing',
        mountPointId: 'mp-uploads',
        mountPointName: 'Quilltap Uploads',
        mountStoreType: 'documents',
        relativePath: 'photos/2026-05-15T00-00-00.000Z-kettle.png',
        isPhotoAlbum: true,
        linkedAt: '2026-05-15T00:00:00.000Z',
        linkedBy: 'You',
        linkedById: 'user-1',
        caption: null,
        tags: [],
      }],
    });

    await expect(
      saveToUserGallery({ linkId: 'file-1', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('already saved');

    // The re-save guard must key off the hash of the actual bytes, not the
    // FileEntry's upload-time input hash (which can diverge across a transcode).
    expect(mockAlbumCheck).toHaveBeenCalledWith(BYTES_SHA, expect.anything(), { onlyIn: 'mp-uploads' });
    expect(mockAlbumCheck).not.toHaveBeenCalledWith(SHA, expect.anything(), expect.anything());
  });

  it('saves a new image — links blob, chunks the markdown, returns metadata', async () => {
    const repos = buildRepos();
    mockResolve.mockResolvedValue({ linkId: 'link-file-1', via: 'link', link: HELD_LINK });
    repos.docMountLinkMeta.findByLinkIds.mockResolvedValue(new Map([['link-file-1', baseMeta]]));
    mockAlbumCheck.mockResolvedValue({ count: 0, linkers: [] });
    mockReadBytes.mockResolvedValue({ bytes: BYTES });
    repos.docMountFileLinks.linkBlobContent.mockResolvedValue({
      link: { id: 'new-link', mountPointId: 'mp-uploads', relativePath: 'photos/x.png', sha256: BYTES_SHA },
      file: { id: 'new-file' },
      blobId: 'new-blob',
    });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-uploads', name: 'Quilltap Uploads' });

    const result = await saveToUserGallery({
      linkId: 'file-1',
      caption: 'sunday morning',
      tags: ['cozy'],
      userId: 'user-1',
      repos: repos as any,
    });

    // sha256 reported and linked is the hash of the stored bytes, not the
    // FileEntry's upload-time input hash.
    // `fileId` is the source link's content id (no files row needed).
    expect(result).toMatchObject({
      linkId: 'new-link',
      mountPointId: 'mp-uploads',
      mountPointName: 'Quilltap Uploads',
      fileId: 'content-1',
      sha256: BYTES_SHA,
    });
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({
        mountPointId: 'mp-uploads',
        sha256: BYTES_SHA,
        description: 'sunday morning',
        extractionStatus: 'converted',
        originalFileName: 'kettle.png',
        storedMimeType: 'image/webp',
      })
    );
    // The provenance in the kept-image sidecar comes from the link's meta.
    const { extractedText } = repos.docMountFileLinks.linkBlobContent.mock.calls[0][0];
    expect(extractedText).toContain('a copper kettle');
    expect(extractedText).toContain('grok-image-v2');
  });
});

describe('saveToUserGallery from an album link (#260)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetStore.mockResolvedValue({ mountPointId: 'mp-uploads' });
  });

  const ALBUM_LINK = {
    id: 'album-link',
    fileId: 'blob-file-1',
    fileName: 'portrait.webp',
    originalFileName: 'portrait.png',
    originalMimeType: 'image/png',
  };

  function primeLinkSave(repos: ReturnType<typeof buildRepos>) {
    mockResolve.mockResolvedValue({ linkId: 'album-link', via: 'link', link: ALBUM_LINK });
    mockReadBytes.mockResolvedValue({ bytes: BYTES });
    mockAlbumCheck.mockResolvedValue({ count: 1, linkers: [] });
    repos.docMountFileLinks.linkBlobContent.mockResolvedValue({
      link: { id: 'new-link', mountPointId: 'mp-uploads', relativePath: 'photos/x.png', sha256: BYTES_SHA },
      file: { id: 'new-file' },
      blobId: 'new-blob',
    });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-uploads', name: 'Quilltap Uploads' });
  }

  it('saves the linked bytes without looking for a FileEntry', async () => {
    const repos = buildRepos();
    primeLinkSave(repos);

    const result = await saveToUserGallery({ linkId: 'album-link', userId: 'user-1', repos: repos as any });

    // No row describes an album picture; its bytes come from its link, and
    // its type is the stored bytes' (a `.webp` name).
    expect(mockReadBytes).toHaveBeenCalledWith(ALBUM_LINK);
    expect(result).toMatchObject({ linkId: 'new-link', fileId: 'blob-file-1', sha256: BYTES_SHA });
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({ originalFileName: 'portrait.png', originalMimeType: 'image/webp', sha256: BYTES_SHA })
    );
  });

  it('reports a missing link as "Image not found"', async () => {
    const repos = buildRepos();
    mockResolve.mockResolvedValue(null);
    await expect(
      saveToUserGallery({ linkId: 'gone', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('Image not found: gone');
  });

  it('a files.id names no stored file (Phase 5): "Image not found", and no row is read for bytes', async () => {
    const repos = buildRepos();
    mockResolve.mockResolvedValue(null);
    await expect(
      saveToUserGallery({ linkId: 'retired-file-1', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('Image not found: retired-file-1');
    expect(mockReadBytes).not.toHaveBeenCalled();
  });
});

describe('listUserGallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetStore.mockResolvedValue({ mountPointId: 'mp-uploads' });
  });

  it('returns an empty list when no enabled mount points have photos/ links', async () => {
    const repos = buildRepos();
    repos.docMountPoints.findReadable.mockResolvedValue([{ id: 'mp-uploads' }]);
    repos.docMountFileLinks.findByMountPointId.mockResolvedValue([]);
    const result = await listUserGallery({ userId: 'user-1', repos: repos as any });
    expect(result).toEqual({ entries: [], total: 0, hasMore: false });
  });

  const SHA_A = 'a'.repeat(64);
  const SHA_B = 'b'.repeat(64);
  const SHA_C = 'c'.repeat(64);

  function link(id: string, mountPointId: string, relativePath: string, createdAt: string, sha256: string) {
    const fileName = relativePath.split('/').pop()!;
    return { id, mountPointId, relativePath, createdAt, sha256, originalMimeType: 'image/png', fileName, fileSizeBytes: 100, extractedText: '' };
  }

  function seedThreeStores(repos: ReturnType<typeof buildRepos>) {
    const stores = {
      'mp-uploads': { id: 'mp-uploads', storeType: 'documents', enabled: true },
      'mp-project': { id: 'mp-project', storeType: 'documents', enabled: true },
      'mp-vault-charlie': { id: 'mp-vault-charlie', storeType: 'character', enabled: true },
    } as Record<string, { id: string; storeType: string; enabled: boolean }>;
    repos.docMountPoints.findReadable.mockResolvedValue(Object.values(stores));
    repos.docMountPoints.findById.mockImplementation(async (id: string) => stores[id] ?? null);
    repos.docMountFileLinks.findByMountPointId.mockImplementation(async (id: string) => {
      if (id === 'mp-uploads') {
        return [
          link('l-old', 'mp-uploads', 'photos/a.png', '2026-05-13T00:00:00.000Z', SHA_A),
          link('l-other', 'mp-uploads', 'chat/c.png', '2026-05-14T00:00:00.000Z', SHA_B),
        ];
      }
      if (id === 'mp-project') {
        // Same sha as l-old — should dedupe with this newer link surfaced as primary.
        return [link('l-newest-dup', 'mp-project', 'photos/a-redux.png', '2026-05-15T00:00:00.000Z', SHA_A)];
      }
      if (id === 'mp-vault-charlie') {
        return [
          link('l-vault-dup', 'mp-vault-charlie', 'photos/a-again.png', '2026-05-16T00:00:00.000Z', SHA_A),
          link('l-vault-only', 'mp-vault-charlie', 'photos/d.png', '2026-05-14T12:00:00.000Z', SHA_C),
        ];
      }
      return [];
    });
    mockLinkSummary.mockResolvedValue({ count: 1, linkers: [] });
  }

  it('aggregates photos/ links across every non-character store, deduped by sha256, newest-first', async () => {
    const repos = buildRepos();
    seedThreeStores(repos);

    const result = await listUserGallery({ userId: 'user-1', repos: repos as any });

    // The vault is skipped entirely — not even its newer duplicate of SHA_A
    // is chosen as primary — and its own picture (SHA_C) is absent.
    expect(result.total).toBe(1);
    expect(result.entries.map(e => e.linkId)).toEqual(['l-newest-dup']);
    expect(repos.docMountFileLinks.findByMountPointId).not.toHaveBeenCalledWith('mp-vault-charlie');
    expect(result.hasMore).toBe(false);
  });

  it('lists one character vault when that album is chosen', async () => {
    const repos = buildRepos();
    seedThreeStores(repos);

    const result = await listUserGallery({ mountPointId: 'mp-vault-charlie', userId: 'user-1', repos: repos as any });

    expect(result.entries.map(e => e.linkId)).toEqual(['l-vault-dup', 'l-vault-only']);
    expect(repos.docMountFileLinks.findByMountPointId).toHaveBeenCalledTimes(1);
  });

  it('lists one document store when that album is chosen', async () => {
    const repos = buildRepos();
    seedThreeStores(repos);

    const result = await listUserGallery({ mountPointId: 'mp-uploads', userId: 'user-1', repos: repos as any });

    expect(result.entries.map(e => e.linkId)).toEqual(['l-old']);
  });

  it('refuses an album that does not exist or may not be read', async () => {
    const repos = buildRepos();
    seedThreeStores(repos);

    await expect(
      listUserGallery({ mountPointId: 'mp-gone', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('Album not found');
  });
});

describe('removeFromUserGallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetStore.mockResolvedValue({ mountPointId: 'mp-uploads' });
  });

  it('returns deleted: false when the link is unknown', async () => {
    const repos = buildRepos();
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue(null);
    const result = await removeFromUserGallery({ linkId: 'missing', userId: 'user-1', repos: repos as any });
    expect(result).toEqual({ deleted: false, fileGC: false });
  });

  it('accepts deletion of a photos/ link in any non-character store, through deleteStoredFile', async () => {
    const repos = buildRepos();
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({
      id: 'l-project',
      fileId: 'file-1',
      mountPointId: 'mp-project',
      relativePath: 'photos/x.png',
    });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-project', storeType: 'documents' });
    mockDeleteStoredFile.mockResolvedValue({
      status: 'deleted', linkId: 'l-project', mountPointId: 'mp-project', relativePath: 'photos/x.png', dissociated: false,
    });
    // Another link still holds the bytes.
    repos.docMountFileLinks.count.mockResolvedValue(1);

    const result = await removeFromUserGallery({ linkId: 'l-project', userId: 'user-1', repos: repos as any });
    expect(result).toEqual({ deleted: true, fileGC: false });
    expect(mockDeleteStoredFile).toHaveBeenCalledWith('l-project', { dissociate: undefined }, repos);
    expect(repos.docMountFileLinks.deleteWithGC).not.toHaveBeenCalled();
  });

  it('removes nothing and names the uses when the photo is in use', async () => {
    const repos = buildRepos();
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({
      id: 'l-ok',
      fileId: 'file-1',
      mountPointId: 'mp-uploads',
      relativePath: 'photos/ok.png',
    });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-uploads', storeType: 'documents' });
    const associations = { characters: [{ id: 'c1', name: 'Ada', usage: 'default' as const }], messages: [] };
    mockDeleteStoredFile.mockResolvedValue({ status: 'in-use', linkId: 'l-ok', associations });

    const result = await removeFromUserGallery({ linkId: 'l-ok', userId: 'user-1', repos: repos as any });
    expect(result).toEqual({ deleted: false, fileGC: false, inUse: associations });
  });

  it("refuses a character vault's photo — that album has its own door", async () => {
    const repos = buildRepos();
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({
      id: 'l-vault',
      mountPointId: 'mp-some-vault',
      relativePath: 'photos/x.png',
    });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-some-vault', storeType: 'character' });

    await expect(
      removeFromUserGallery({ linkId: 'l-vault', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('not a gallery entry');
    expect(mockDeleteStoredFile).not.toHaveBeenCalled();
  });

  it('refuses to delete a link outside photos/', async () => {
    const repos = buildRepos();
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({
      id: 'l-chat',
      mountPointId: 'mp-uploads',
      relativePath: 'chat/x.png',
    });
    await expect(
      removeFromUserGallery({ linkId: 'l-chat', userId: 'user-1', repos: repos as any })
    ).rejects.toThrow('not a gallery entry');
  });

  it('deletes a valid gallery entry through deleteStoredFile, passing dissociate on', async () => {
    const repos = buildRepos();
    repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({
      id: 'l-ok',
      fileId: 'file-1',
      mountPointId: 'mp-uploads',
      relativePath: 'photos/ok.png',
    });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-uploads', storeType: 'documents' });
    mockDeleteStoredFile.mockResolvedValue({
      status: 'deleted', linkId: 'l-ok', mountPointId: 'mp-uploads', relativePath: 'photos/ok.png', dissociated: true,
    });

    const result = await removeFromUserGallery({ linkId: 'l-ok', dissociate: true, userId: 'user-1', repos: repos as any });
    expect(result).toEqual({ deleted: true, fileGC: true });
    expect(mockDeleteStoredFile).toHaveBeenCalledWith('l-ok', { dissociate: true }, repos);
  });
});
