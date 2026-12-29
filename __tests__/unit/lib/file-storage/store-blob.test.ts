/**
 * The storage bridges' blob write and instance-store lookup
 * (`lib/file-storage/store-blob.ts`). The delete by `mount-blob:` key went
 * with the `files` table (refactor 4.17 Phase 11): a stored file is deleted
 * by its link, through `deleteStoredFile`.
 */

import {
  requireInstanceStore,
  resolveInstanceStore,
  writeStoreBlob,
} from '@/lib/file-storage/store-blob';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { getRepositories } from '@/lib/repositories/factory';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { convertWrittenSvgBlobs } from '@/lib/mount-index/svg-blob-conversion';
import { readError } from '@/__tests__/helpers/sqlite-fault';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/instance-settings', () => ({ getBuiltInStoreIdOrThrow: jest.fn(async () => 'mp-up') }));
jest.mock('@/lib/mount-index/store-file', () => ({ storeMountFile: jest.fn() }));
jest.mock('@/lib/mount-index/svg-blob-conversion', () => ({ convertWrittenSvgBlobs: jest.fn() }));

/** What marks the job child (`lib/process/runtime.ts`). */
const JOB_CHILD_ENV = 'QUILLTAP_JOB_CHILD';
const JOB_CHILD_ON = '1';

function makeRepos() {
  const repos = {
    docMountPoints: {
      refreshStats: jest.fn(async () => undefined),
      findById: jest.fn(),
    },
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  return repos;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('writeStoreBlob', () => {
  const stored = {
    mountPointId: 'mp-1', relativePath: 'chat/pic (2).webp', kind: 'blob' as const, fileType: 'blob' as const,
    sha256: 'abc', converted: true, sizeBytes: 10, storedMimeType: 'image/webp', mtime: 1, fileId: 'content-1', linkId: 'link-1', blobId: 'blob-1',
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

  describe('an SVG kept as a document (#1014)', () => {
    const drawing = { ...stored, relativePath: 'chat/Map (2).SVG', storedMimeType: 'image/svg+xml' };
    const write = (extra: Partial<Parameters<typeof writeStoreBlob>[0]> = {}) => writeStoreBlob({
      mountPointId: 'mp-1', relativePath: 'chat/Map.SVG', content: Buffer.from('<svg/>'), contentType: 'image/svg+xml',
      collision: 'unique-suffix', ...extra,
    });

    beforeEach(() => {
      jest.mocked(storeMountFile).mockReset().mockResolvedValue(drawing);
      jest.mocked(convertWrittenSvgBlobs).mockReset().mockResolvedValue({ converted: 1, failed: 0 });
    });

    it('converts the link it wrote, once its meta is in place', async () => {
      const order: string[] = [];
      jest.mocked(getRepositories).mockReturnValue({
        docMountLinkMeta: { upsertLinkMeta: jest.fn(async () => { order.push('meta'); }) },
      } as never);
      jest.mocked(convertWrittenSvgBlobs).mockImplementation(async () => { order.push('convert'); return { converted: 1, failed: 0 }; });

      const result = await write({ svgAsDocument: true, meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] } as never });

      expect(convertWrittenSvgBlobs).toHaveBeenCalledWith(['link-1']);
      expect(order).toEqual(['meta', 'convert']);
      expect(result).toMatchObject({ linkId: 'link-1', relativePath: 'chat/Map (2).SVG', sha256: 'abc' });
    });

    it('asks for no conversion unless the bridge wants one, or for any other file', async () => {
      await write();
      jest.mocked(storeMountFile).mockResolvedValue(stored);
      await write({ svgAsDocument: true });
      expect(convertWrittenSvgBlobs).not.toHaveBeenCalled();
    });

    it('still answers when the conversion failed: the file is a picture', async () => {
      jest.mocked(convertWrittenSvgBlobs).mockResolvedValue({ converted: 0, failed: 1 });
      await expect(write({ svgAsDocument: true })).resolves.toMatchObject({ linkId: 'link-1', blobId: 'blob-1' });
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
    const repos = makeRepos();
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-up', mountType: 'database' });

    expect(await resolveInstanceStore(async () => 'mp-up', 'Quilltap Uploads')).toEqual({ mountPointId: 'mp-up' });
  });

  it('answers null when unset, missing or folder-backed', async () => {
    const repos = makeRepos();
    expect(await resolveInstanceStore(async () => null, 'X')).toBeNull();

    repos.docMountPoints.findById.mockResolvedValue(null);
    expect(await resolveInstanceStore(async () => 'mp-gone', 'X')).toBeNull();

    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-fs', mountType: 'filesystem' });
    expect(await resolveInstanceStore(async () => 'mp-fs', 'X')).toBeNull();
  });

  it('rejects when the setting cannot be read: that is not "no such store" (5.1, S1.P14)', async () => {
    makeRepos();
    await expect(resolveInstanceStore(async () => { throw readError('instance_settings'); }, 'X'))
      .rejects.toMatchObject({ code: 'READ_FAILED' });
  });
});

describe('requireInstanceStore', () => {
  const ask = () => requireInstanceStore('userUploadsMountPointId', 'Quilltap Uploads');

  it('answers the store when it is in the database', async () => {
    makeRepos().docMountPoints.findById.mockResolvedValue({ id: 'mp-up', mountType: 'database' });
    await expect(ask()).resolves.toEqual({ mountPointId: 'mp-up' });
  });

  it('tells a store in a folder from one that is not there, and names no path', async () => {
    const repos = makeRepos();
    repos.docMountPoints.findById.mockResolvedValue({ id: 'mp-up', name: 'My Uploads', mountType: 'filesystem', basePath: '/srv/uploads' });
    const refused = await ask().then(() => null, (err) => err);
    expect(refused).toMatchObject({ code: 'CONFLICT', message: expect.stringMatching(/"My Uploads" is in a folder.*Convert/) });
    expect(refused.message).not.toContain('/srv');

    repos.docMountPoints.findById.mockResolvedValue(null);
    await expect(ask()).rejects.toThrow('has not been provisioned');
  });

  it('does not take a pointer it could not read for a store that is not there', async () => {
    makeRepos();
    jest.mocked(getBuiltInStoreIdOrThrow).mockRejectedValueOnce(new Error('disk I/O error'));
    await expect(ask()).rejects.toThrow('disk I/O error');
  });
});
