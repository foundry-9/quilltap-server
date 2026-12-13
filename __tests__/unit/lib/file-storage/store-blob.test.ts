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
 * It used to delete every link to the content, everywhere; then every link
 * in the key's store, so a copy of an upload elsewhere in the store went with
 * it (#401). A row now names the one link its write made (`mountLinkId`),
 * and a row from before that column falls back to the link its name and age
 * point to, leaving the link alone when another such row would claim it.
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
/** What marks the job child (`lib/process/runtime.ts`). */
const JOB_CHILD_ENV = 'QUILLTAP_JOB_CHILD';
const JOB_CHILD_ON = '1';

interface Link {
  id: string;
  mountPointId: string;
  relativePath: string;
  fileName?: string;
  originalFileName?: string | null;
  createdAt?: string;
}

interface Row { id: string; mountLinkId?: string | null; originalFilename?: string; createdAt?: string }

function makeRepos(options: {
  links: Link[];
  fileRows?: Row[];
  blob?: { id: string; fileId: string } | null;
  /** Retired files.id → link id (`doc_mount_link_aliases`, refactor 4.17 Phase 4). */
  aliases?: Record<string, string>;
}) {
  const repos = {
    docMountLinkAliases: {
      findLinkIdByLegacyFileId: jest.fn(async (id: string) => options.aliases?.[id] ?? null),
    },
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

    await deleteMountBlob(KEY, { id: 'file-1' });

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

    await deleteMountBlob(KEY, { id: 'file-1' });

    expect(deleted(repos)).toEqual(['l-own']);
  });

  it('leaves a picture kept in the photo album of the same vault', async () => {
    const repos = makeRepos({
      links: [
        { id: 'l-roll', mountPointId: 'mp-vault', relativePath: 'images/history/roll.webp' },
        { id: 'l-album', mountPointId: 'mp-vault', relativePath: 'photos/roll.webp' },
      ],
    });

    await deleteMountBlob('mount-blob:mp-vault:blob-1', { id: 'file-1' });

    expect(deleted(repos)).toEqual(['l-roll']);
  });

  describe('a row that names its link (#401)', () => {
    it('deletes exactly that link and leaves a copy elsewhere in the store', async () => {
      // Upload a.pdf, copy it to b/a.pdf: one content row, two links, one key.
      const repos = makeRepos({
        links: [
          { id: 'l-upload', mountPointId: 'mp-project', relativePath: 'uploads/a.pdf', createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'l-copy', mountPointId: 'mp-project', relativePath: 'b/a.pdf', createdAt: '2026-01-02T00:00:00.000Z' },
        ],
        fileRows: [{ id: 'file-1', mountLinkId: 'l-upload' }],
      });

      await deleteMountBlob(KEY, { id: 'file-1', mountLinkId: 'l-upload' });

      expect(deleted(repos)).toEqual(['l-upload']);
    });

    it('of two identical uploads, deletes only its own', async () => {
      // x.png and y.png hold the same bytes: one blob, one key, two rows.
      const repos = makeRepos({
        links: [
          { id: 'l-x', mountPointId: 'mp-project', relativePath: 'images/x.webp' },
          { id: 'l-y', mountPointId: 'mp-project', relativePath: 'images/y.webp' },
        ],
        fileRows: [{ id: 'file-x', mountLinkId: 'l-x' }, { id: 'file-y', mountLinkId: 'l-y' }],
      });

      await deleteMountBlob(KEY, { id: 'file-y', mountLinkId: 'l-y' });

      expect(deleted(repos)).toEqual(['l-y']);
    });

    it('takes nothing when its link is gone or now holds other bytes', async () => {
      // The link was deleted from the browser, or a later write re-pointed it:
      // either way it is not among the key's links any more.
      const repos = makeRepos({
        links: [{ id: 'l-copy', mountPointId: 'mp-project', relativePath: 'b/a.pdf' }],
        fileRows: [{ id: 'file-1', mountLinkId: 'l-upload' }],
      });

      await deleteMountBlob(KEY, { id: 'file-1', mountLinkId: 'l-upload' });

      expect(deleted(repos)).toEqual([]);
    });

    it('takes nothing when its link has moved to another store or into the album', async () => {
      const repos = makeRepos({
        links: [{ id: 'l-own', mountPointId: 'mp-other-project', relativePath: 'moved/a.pdf' }],
      });
      await deleteMountBlob(KEY, { id: 'file-1', mountLinkId: 'l-own' });
      expect(deleted(repos)).toEqual([]);

      const album = makeRepos({
        links: [{ id: 'l-own', mountPointId: 'mp-project', relativePath: 'photos/a.webp' }],
      });
      await deleteMountBlob(KEY, { id: 'file-1', mountLinkId: 'l-own' });
      expect(deleted(album)).toEqual([]);
    });

    it('leaves a link another row names too', async () => {
      const repos = makeRepos({
        links: [{ id: 'l-shared', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' }],
        fileRows: [{ id: 'file-1', mountLinkId: 'l-shared' }, { id: 'file-2', mountLinkId: 'l-shared' }],
      });

      await deleteMountBlob(KEY, { id: 'file-1', mountLinkId: 'l-shared' });

      expect(deleted(repos)).toEqual([]);
    });
  });

  describe('a row from before mountLinkId', () => {
    it('takes the link its name and age point to, and leaves a later copy', async () => {
      const repos = makeRepos({
        links: [
          { id: 'l-copy', mountPointId: 'mp-project', relativePath: 'b/a.pdf', fileName: 'a.pdf', originalFileName: 'a.pdf', createdAt: '2026-03-01T00:00:00.000Z' },
          { id: 'l-upload', mountPointId: 'mp-project', relativePath: 'uploads/a.pdf', fileName: 'a.pdf', originalFileName: 'a.pdf', createdAt: '2026-01-01T00:00:00.050Z' },
        ],
        fileRows: [{ id: 'file-1', originalFilename: 'a.pdf', createdAt: '2026-01-01T00:00:00.000Z' }],
      });

      await deleteMountBlob(KEY, { id: 'file-1', originalFilename: 'a.pdf', createdAt: '2026-01-01T00:00:00.000Z' });

      expect(deleted(repos)).toEqual(['l-upload']);
    });

    it('of two identical older uploads, takes the one with its name', async () => {
      const repos = makeRepos({
        links: [
          { id: 'l-x', mountPointId: 'mp-project', relativePath: 'images/x.webp', fileName: 'x.webp', originalFileName: 'x.png' },
          { id: 'l-y', mountPointId: 'mp-project', relativePath: 'images/y.webp', fileName: 'y.webp', originalFileName: 'y.png' },
        ],
        fileRows: [{ id: 'file-x', originalFilename: 'x.png' }, { id: 'file-y', originalFilename: 'y.png' }],
      });

      await deleteMountBlob(KEY, { id: 'file-x', originalFilename: 'x.png' });

      expect(deleted(repos)).toEqual(['l-x']);
    });

    it('removes nothing when another older row would claim the same link', async () => {
      // The same bytes uploaded twice into one store, with nothing to tell
      // the rows' links apart.
      const repos = makeRepos({
        links: [
          { id: 'l-first', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' },
          { id: 'l-second', mountPointId: 'mp-project', relativePath: 'chat/pic (2).webp' },
        ],
        fileRows: [{ id: 'file-1' }, { id: 'file-2' }],
      });

      await deleteMountBlob(KEY, { id: 'file-1' });

      expect(deleted(repos)).toEqual([]);
    });

    it('of twins the migration matched one to one, takes the link its alias names, not the guess', async () => {
      // Two older rows, identical bytes and name: the guess cannot tell them
      // apart (it would leave both), but the reference rewrite gave each its
      // own link, and that match decides.
      const twins = {
        links: [
          { id: 'l-first', mountPointId: 'mp-project', relativePath: 'chat/pic.webp', fileName: 'pic.webp', createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'l-second', mountPointId: 'mp-project', relativePath: 'chat/pic (2).webp', fileName: 'pic (2).webp', createdAt: '2026-01-02T00:00:00.000Z' },
        ],
        fileRows: [{ id: 'file-1', originalFilename: 'pic.webp' }, { id: 'file-2', originalFilename: 'pic.webp' }],
        aliases: { 'file-1': 'l-second', 'file-2': 'l-first' },
      };
      const repos = makeRepos(twins);
      await deleteMountBlob(KEY, { id: 'file-1', originalFilename: 'pic.webp' });
      expect(deleted(repos)).toEqual(['l-second']);

      const other = makeRepos(twins);
      await deleteMountBlob(KEY, { id: 'file-2', originalFilename: 'pic.webp' });
      expect(deleted(other)).toEqual(['l-first']);
    });

    it('takes nothing when its alias names a link another row\'s alias shares, or one in the album', async () => {
      const shared = makeRepos({
        links: [{ id: 'l-only', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' }],
        fileRows: [{ id: 'file-1' }, { id: 'file-2' }],
        aliases: { 'file-1': 'l-only', 'file-2': 'l-only' },
      });
      await deleteMountBlob(KEY, { id: 'file-1' });
      expect(deleted(shared)).toEqual([]);

      const album = makeRepos({
        links: [
          { id: 'l-photo', mountPointId: 'mp-project', relativePath: 'photos/pic.webp' },
          { id: 'l-plain', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' },
        ],
        fileRows: [{ id: 'file-1' }],
        aliases: { 'file-1': 'l-photo' },
      });
      await deleteMountBlob(KEY, { id: 'file-1' });
      // The alias decides; the plain copy is not taken instead.
      expect(deleted(album)).toEqual([]);
    });

    it('never takes a link a newer row names', async () => {
      const repos = makeRepos({
        links: [
          { id: 'l-old', mountPointId: 'mp-project', relativePath: 'chat/pic.webp', createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'l-new', mountPointId: 'mp-project', relativePath: 'chat/pic (2).webp', createdAt: '2025-12-31T00:00:00.000Z' },
        ],
        fileRows: [{ id: 'file-old' }, { id: 'file-new', mountLinkId: 'l-new' }],
      });

      await deleteMountBlob(KEY, { id: 'file-old', createdAt: '2025-12-31T00:00:00.000Z' });

      expect(deleted(repos)).toEqual(['l-old']);
    });
  });

  it('does nothing for a blob that is already gone or a key that is not one', async () => {
    const gone = makeRepos({ links: [], blob: null });
    await deleteMountBlob(KEY, { id: 'file-1' });
    expect(gone.docMountFileLinks.findByFileId).not.toHaveBeenCalled();

    const notAKey = makeRepos({ links: [] });
    await deleteMountBlob('_thumbnails/x.webp', { id: 'file-1' });
    expect(notAKey.docMountBlobs.findById).not.toHaveBeenCalled();
  });

  it('does not guess when the rows using the key cannot be read', async () => {
    const repos = makeRepos({ links: [{ id: 'l-own', mountPointId: 'mp-project', relativePath: 'chat/pic.webp' }] });
    repos.files.findAllByStorageKey.mockRejectedValue(new Error('database is locked'));

    await expect(deleteMountBlob(KEY, { id: 'file-1' })).rejects.toThrow('database is locked');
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

  describe('the link\'s meta and subjects (refactor 4.17 Phase 7)', () => {
    const META = { category: 'IMAGE' as const, source: 'GENERATED' as const, generationKey: 'roll-key', tags: [] };

    function withMetaRepo(fails = false) {
      const order: string[] = [];
      jest.mocked(storeMountFile).mockImplementation(async () => { order.push('store'); return stored; });
      const upsertLinkMeta = jest.fn(async () => {
        order.push('meta');
        if (fails) throw new Error('mount index is read-only');
      });
      jest.mocked(getRepositories).mockReturnValue({ docMountLinkMeta: { upsertLinkMeta } } as never);
      return { upsertLinkMeta, order };
    }

    it('writes them beside the new link, in the parent, right after the store has the bytes', async () => {
      const { upsertLinkMeta, order } = withMetaRepo();

      await writeStoreBlob({
        mountPointId: 'mp-1', relativePath: 'images/history/roll.png', content: Buffer.from('x'), contentType: 'image/png',
        collision: 'unique-suffix', meta: META, subjects: ['chat-1', 'char-1'],
      });

      expect(upsertLinkMeta).toHaveBeenCalledWith('link-1', { meta: META, subjects: ['chat-1', 'char-1'] });
      expect(order).toEqual(['store', 'meta']);
    });

    it('writes nothing for a write that carries neither (a document a character saves)', async () => {
      const { upsertLinkMeta } = withMetaRepo();

      await writeStoreBlob({
        mountPointId: 'mp-1', relativePath: 'notes/report.pdf', content: Buffer.from('x'), contentType: 'application/pdf',
        collision: 'overwrite',
      });

      expect(upsertLinkMeta).not.toHaveBeenCalled();
    });

    it('fails the write when the meta cannot be written, so no files row is made without it', async () => {
      withMetaRepo(true);

      await expect(writeStoreBlob({
        mountPointId: 'mp-1', relativePath: 'chat/pic.png', content: Buffer.from('x'), contentType: 'image/png',
        collision: 'unique-suffix', meta: META,
      })).rejects.toThrow('mount index is read-only');
    });

    it('refuses to write meta in the job child, where a bridge must have bounced to the parent first', async () => {
      const { writeLinkMeta } = await import('@/lib/file-storage/link-meta-write');
      const { upsertLinkMeta } = withMetaRepo();
      const previous = process.env[JOB_CHILD_ENV];
      process.env[JOB_CHILD_ENV] = JOB_CHILD_ON;
      try {
        await expect(writeLinkMeta('link-1', { meta: META })).rejects.toThrow('parent-process only');
        // Nothing to write is no refusal.
        await expect(writeLinkMeta('link-1', {})).resolves.toBeUndefined();
      } finally {
        if (previous === undefined) delete process.env[JOB_CHILD_ENV];
        else process.env[JOB_CHILD_ENV] = previous;
      }
      expect(upsertLinkMeta).not.toHaveBeenCalled();
    });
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
