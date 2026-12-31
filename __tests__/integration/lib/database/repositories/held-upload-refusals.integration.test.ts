/**
 * The links repository keeps the bytes that only the database holds (S9.P2): a
 * caller that goes by the disk cannot drop them, whatever it forgot to ask.
 *
 * The real repository against a real in-memory SQLite database.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'path';

import { logger } from '@/lib/logger';
import { sha256OfString } from '@/lib/utils/sha256';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;
let links: DocMountFileLinksRepository;
let blobs: DocMountBlobsRepository;
let chunks: DocMountChunksRepository;

const SHELF = '0b8f3f0e-5f5a-4c1e-9d0a-3a1f6d2c7b11';
const REFUSED = { name: 'HeldUploadError', code: 'CONFLICT' };
const upload = async () => (await links.linkBlobContent({
  mountPointId: SHELF, relativePath: 'map.pdf', fileName: 'map.pdf', folderId: null, fileType: 'pdf',
  originalFileName: 'map.pdf', originalMimeType: 'application/pdf', storedMimeType: 'application/pdf',
  sha256: sha256OfString('the uploaded map'), data: Buffer.from('the uploaded map'), normalizeImages: false,
})).link;
const fileWith = (text: string, more: object = {}) => links.linkFilesystemFile({
  mountPointId: SHELF, relativePath: 'map.pdf', fileName: 'map.pdf', fileType: 'pdf',
  sha256: sha256OfString(text), fileSizeBytes: text.length, lastModified: '2026-12-28T10:00:00.000Z', ...more,
});
const held = async (fileId: string) => (await blobs.readDataByFileId(fileId))?.toString() ?? null;
const contentRows = () => (db.prepare('SELECT COUNT(*) AS n FROM doc_mount_files').get() as { n: number }).n;

beforeEach(async () => {
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;
  links = new DocMountFileLinksRepository();
  blobs = new DocMountBlobsRepository();
  chunks = new DocMountChunksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await blobs.findByFileId('seed');
  await chunks.findByLinkId('seed');
});

afterEach(() => {
  jest.restoreAllMocks();
  db.close();
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('linkFilesystemFile over an upload', () => {
  it('is refused for other bytes, and changes nothing', async () => {
    const link = await upload();
    await expect(fileWith('another map')).rejects.toMatchObject(REFUSED);
    expect(await links.findByIdWithContent(link.id)).toEqual(link);
    expect(await held(link.fileId)).toBe('the uploaded map');
    expect(contentRows()).toBe(1);
  });

  it('takes the entry when the caller says that the file replaces the upload', async () => {
    const link = await upload();
    expect(await fileWith('another map', { replacesUpload: true })).toMatchObject({ id: link.id, source: 'filesystem' });
    expect(await held(link.fileId)).toBeNull();
  });

  it('takes the entry for the same bytes', async () => {
    const link = await upload();
    expect(await fileWith('the uploaded map')).toMatchObject({ id: link.id, source: 'filesystem' });
  });

  it('goes on taking a new version of a file on disk', async () => {
    const { id } = await fileWith('one');
    expect(await fileWith('two')).toMatchObject({ id, sha256: sha256OfString('two') });
  });
});

describe('replaceForLink with the chunks of a file on disk', () => {
  const chunk = (content: string) => [{ chunkIndex: 0, content, tokenCount: 2, headingContext: null }];
  const chunksOf = async (id: string) => (await chunks.findByLinkId(id)).map(({ content }) => content);

  it('is refused for an upload with other bytes, and changes nothing', async () => {
    const link = await upload();
    await chunks.replaceForLink(link.id, SHELF, chunk('the uploaded map'));
    const before = await links.findByIdWithContent(link.id);
    await expect(chunks.replaceForLink(link.id, SHELF, chunk('another map'), { forDiskFile: sha256OfString('another map') }))
      .rejects.toMatchObject(REFUSED);
    expect(await chunksOf(link.id)).toEqual(['the uploaded map']);
    expect(await links.findByIdWithContent(link.id)).toEqual(before);
  });

  it('writes them for the same bytes, and for a file on disk', async () => {
    const link = await upload();
    await chunks.replaceForLink(link.id, SHELF, chunk('the uploaded map'), { forDiskFile: sha256OfString('the uploaded map') });
    expect(await chunksOf(link.id)).toEqual(['the uploaded map']);
    const file = await fileWith('one', { replacesUpload: true });
    await chunks.replaceForLink(file.id, SHELF, chunk('two'), { forDiskFile: sha256OfString('two') });
    expect(await chunksOf(file.id)).toEqual(['two']);
  });
});

describe('deleteWithGC for a file that has gone from disk', () => {
  it('is refused for an upload, and changes nothing', async () => {
    const link = await upload();
    await expect(links.deleteWithGC(link.id, undefined, { forGoneFile: true })).rejects.toMatchObject(REFUSED);
    expect(await links.findByIdWithContent(link.id)).toEqual(link);
    expect(await held(link.fileId)).toBe('the uploaded map');
  });

  it('removes the entry of a file, and an upload when it is the upload that is deleted', async () => {
    const file = await fileWith('one');
    expect(await links.deleteWithGC(file.id, undefined, { forGoneFile: true })).toEqual({ fileId: file.fileId, fileGC: true });
    const link = await upload();
    expect(await links.deleteWithGC(link.id)).toEqual({ fileId: link.fileId, fileGC: true });
  });
});
