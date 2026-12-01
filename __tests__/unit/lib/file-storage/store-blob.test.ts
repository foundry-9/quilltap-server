/**
 * Blobs addressed by a `mount-blob:` key (`lib/file-storage/store-blob.ts`).
 *
 * The delete is the part with rules. A key names content, and the store keeps
 * one copy of identical bytes however many places hold them, so deleting "the
 * file" a key belongs to must not take what other holders have:
 *
 *   - the same bytes linked into another store,
 *   - a picture kept in a photo album,
 *   - a second upload of the same bytes, which shares the key.
 *
 * It used to delete every link to the content, everywhere.
 */

import {
  deleteMountBlob,
  resolveInstanceStore,
  writeStoreBlob,
} from '@/lib/file-storage/store-blob';
import { getRepositories } from '@/lib/repositories/factory';
import { storeMountFile } from '@/lib/mount-index/store-file';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/mount-index/store-file', () => ({ storeMountFile: jest.fn() }));

const KEY = 'mount-blob:mp-project:blob-1';

interface Link { id: string; mountPointId: string; relativePath: string }

function makeRepos(options: {
  links: Link[];
  fileRows?: Array<{ id: string }>;
  blob?: { id: string; fileId: string } | null;
}) {
  const repos = {
    docMountBlobs: {
      findById: jest.fn(async () => (options.blob === undefined ? { id: 'blob-1', fileId: 'content-1' } : options.blob)),
    },
    docMountFileLinks: {
      findByFileId: jest.fn(async () => options.links),
      deleteWithGC: jest.fn(async () => ({ fileId: 'content-1', fileGC: false })),
    },
    docMountPoints: {
      refreshStats: jest.fn(async () => undefined),
      findById: jest.fn(),
    },
    files: {
      findAllByStorageKey: jest.fn(async () => options.fileRows ?? [{ id: 'file-1' }]),
    },
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  return repos;
}

const deleted = (repos: ReturnType<typeof makeRepos>) =>
  repos.docMountFileLinks.deleteWithGC.mock.calls.map(call => (call as unknown[])[0]);

beforeEach(() => {
  jest.clearAllMocks();
});

describe('deleteMountBlob', () => {
  it('deletes the one link the key owns', async () => {
    const repos = makeRepos({ links: [{ id: 'l-own', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' }] });

    await deleteMountBlob(KEY, 'file-1');

    expect(deleted(repos)).toEqual(['l-own']);
    expect(repos.docMountPoints.refreshStats).toHaveBeenCalledWith('mp-project');
  });

  it('leaves the same bytes linked into another store', async () => {
    const repos = makeRepos({
      links: [
        { id: 'l-own', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' },
        { id: 'l-elsewhere', mountPointId: 'mp-other-project', relativePath: 'reference/pic.webp' },
      ],
    });

    await deleteMountBlob(KEY, 'file-1');

    expect(deleted(repos)).toEqual(['l-own']);
  });

  it('leaves a picture kept in the photo album of the same vault', async () => {
    const repos = makeRepos({
      links: [
        { id: 'l-roll', mountPointId: 'mp-vault', relativePath: 'images/history/roll.webp' },
        { id: 'l-album', mountPointId: 'mp-vault', relativePath: 'photos/roll.webp' },
      ],
    });

    await deleteMountBlob('mount-blob:mp-vault:blob-1', 'file-1');

    expect(deleted(repos)).toEqual(['l-roll']);
  });

  it('removes nothing while another file row still uses the key', async () => {
    // The same bytes uploaded twice into one store: two rows, one blob, one key.
    const repos = makeRepos({
      links: [
        { id: 'l-first', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' },
        { id: 'l-second', mountPointId: 'mp-project', relativePath: 'chat/pic (2).webp' },
      ],
      fileRows: [{ id: 'file-1' }, { id: 'file-2' }],
    });

    await deleteMountBlob(KEY, 'file-1');

    expect(deleted(repos)).toEqual([]);
  });

  it('takes every link the key owns once the last row using it goes', async () => {
    const repos = makeRepos({
      links: [
        { id: 'l-first', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' },
        { id: 'l-second', mountPointId: 'mp-project', relativePath: 'chat/pic (2).webp' },
      ],
      fileRows: [{ id: 'file-2' }],
    });

    await deleteMountBlob(KEY, 'file-2');

    expect(deleted(repos)).toEqual(['l-first', 'l-second']);
  });

  it('does nothing for a blob that is already gone or a key that is not one', async () => {
    const gone = makeRepos({ links: [], blob: null });
    await deleteMountBlob(KEY, 'file-1');
    expect(gone.docMountFileLinks.findByFileId).not.toHaveBeenCalled();

    const notAKey = makeRepos({ links: [] });
    await deleteMountBlob('_thumbnails/x.webp', 'file-1');
    expect(notAKey.docMountBlobs.findById).not.toHaveBeenCalled();
  });

  it('does not guess when the rows using the key cannot be read', async () => {
    const repos = makeRepos({ links: [{ id: 'l-own', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' }] });
    repos.files.findAllByStorageKey.mockRejectedValue(new Error('database is locked'));

    await expect(deleteMountBlob(KEY, 'file-1')).rejects.toThrow('database is locked');
    expect(deleted(repos)).toEqual([]);
  });
});

describe('writeStoreBlob', () => {
  const stored = {
    mountPointId: 'mp-1', relativePath: 'chat/pic (2).webp', kind: 'blob' as const, fileType: 'blob' as const,
    sha256: 'abc', sizeBytes: 10, storedMimeType: 'image/webp', mtime: 1, fileId: 'content-1', linkId: 'link-1', blobId: 'blob-1',
  };

  it('stores the bytes as a blob and answers with the key and the link', async () => {
    jest.mocked(storeMountFile).mockResolvedValue(stored);

    const result = await writeStoreBlob({
      mountPointId: 'mp-1', relativePath: 'chat/pic.png', content: Buffer.from('x'), contentType: 'image/png',
      collision: 'unique-suffix',
    });

    expect(result).toEqual({
      storageKey: 'mount-blob:mp-1:blob-1', mountPointId: 'mp-1', blobId: 'blob-1', linkId: 'link-1',
      relativePath: 'chat/pic (2).webp', storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'abc',
    });
    expect(storeMountFile).toHaveBeenCalledWith(expect.objectContaining({
      collisionStrategy: 'unique-suffix',
      treatNativeTextAsDocument: false,
      transcodeImages: true,
      extractText: false,
      enqueueEmbedding: false,
      assetStorage: 'database',
      description: undefined,
    }));
  });

  it('indexes text only when asked to', async () => {
    jest.mocked(storeMountFile).mockResolvedValue(stored);

    await writeStoreBlob({
      mountPointId: 'mp-1', relativePath: 'chat/notes.md', content: Buffer.from('x'), contentType: 'text/markdown',
      collision: 'unique-suffix', indexText: true,
    });

    expect(storeMountFile).toHaveBeenCalledWith(expect.objectContaining({ extractText: true, enqueueEmbedding: true }));
  });

  it('refuses a write that produced no blob link', async () => {
    jest.mocked(storeMountFile).mockResolvedValue({ ...stored, blobId: undefined });

    await expect(writeStoreBlob({
      mountPointId: 'mp-1', relativePath: 'x.bin', content: Buffer.from('x'), contentType: 'application/octet-stream',
      collision: 'overwrite',
    })).rejects.toThrow('produced no blob link');
  });
});

describe('resolveInstanceStore', () => {
  it('answers the store when the setting names a database-backed one', async () => {
    const repos = makeRepos({ links: [] });
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-up', mountType: 'database' });

    expect(await resolveInstanceStore(async () => 'mp-up', 'Quilltap Uploads')).toEqual({ mountPointId: 'mp-up' });
  });

  it('answers null when unset, missing, folder-backed, or unreadable', async () => {
    const repos = makeRepos({ links: [] });
    expect(await resolveInstanceStore(async () => null, 'X')).toBeNull();

    repos.docMountPoints.findById.mockResolvedValue(null);
    expect(await resolveInstanceStore(async () => 'mp-gone', 'X')).toBeNull();

    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-fs', mountType: 'filesystem' });
    expect(await resolveInstanceStore(async () => 'mp-fs', 'X')).toBeNull();

    expect(await resolveInstanceStore(async () => { throw new Error('settings unreadable'); }, 'X')).toBeNull();
  });
});
