/**
 * Unit tests for the canonical write/ingest pipeline (lib/mount-index/store-file.ts).
 *
 * Covers: native-text → document routing, binary → blob routing with transcode,
 * PDF text extraction, filesystem-mount writes, collision strategies
 * (error-if-exists / overwrite / unique-suffix), treatNativeTextAsDocument,
 * and the transcodeImages toggle.
 *
 * Strategy: mock getRepositories() and every collaborator (transcode, converter,
 * folder-ensure, reindex, fs writer). No real database or filesystem.
 */

import os from 'os';
import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn().mockReturnValue({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  }),
}));

jest.mock('@/lib/repositories/factory');
const getRepositoriesMock = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  transcodeToWebP: jest.fn(),
  normaliseBlobRelativePath: jest.fn((p: string, mime: string) =>
    mime === 'image/webp' && !p.toLowerCase().endsWith('.webp')
      ? p.replace(/\.[^./]+$/, '.webp')
      : p
  ),
}));
jest.mock('@/lib/mount-index/converters', () => ({ convertBufferToPlainText: jest.fn() }));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn().mockResolvedValue('folder-1'), assertRoomInStore: jest.fn(), assertRoomToSave: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({ emitDocumentWritten: jest.fn() }));
jest.mock('@/lib/mount-index/database-store', () => ({
  writeDatabaseDocument: jest.fn(),
  DatabaseStoreError: class DatabaseStoreError extends Error {},
}));
jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn().mockResolvedValue(0),
}));
jest.mock('@/lib/file-storage/bridge-path-helpers', () => ({
  resolveUniqueRelativePath: jest.fn(),
}));
jest.mock('@/lib/mount-index/file-ops', () => ({
  destExists: jest.fn().mockResolvedValue(false),
  deleteAtDest: jest.fn().mockResolvedValue(undefined),
  writeFsFileBytes: jest.fn(),
}));

import { storeMountFile } from '@/lib/mount-index/store-file';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { transcodeToWebP } from '@/lib/mount-index/blob-transcode';
import { convertBufferToPlainText } from '@/lib/mount-index/converters';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { resolveUniqueRelativePath } from '@/lib/file-storage/bridge-path-helpers';
import { destExists, deleteAtDest, writeFsFileBytes } from '@/lib/mount-index/file-ops';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';

const MOUNT_ID = 'mount-1';
const transcodeMock = transcodeToWebP as jest.Mock;
const convertMock = convertBufferToPlainText as jest.Mock;
const writeDocMock = writeDatabaseDocument as jest.Mock;
const uniquePathMock = resolveUniqueRelativePath as jest.Mock;
const destExistsMock = destExists as jest.Mock;
const deleteAtDestMock = deleteAtDest as jest.Mock;
const writeFsMock = writeFsFileBytes as jest.Mock;
const reindexMock = reindexSingleFile as jest.Mock;

let repos: any;

function makeMount(mountType: 'database' | 'filesystem') {
  return { id: MOUNT_ID, name: 'Test Mount', enabled: true, conversionStatus: 'idle', mountType, basePath: mountType === 'filesystem' ? os.tmpdir() : '' };
}

beforeEach(() => {
  jest.clearAllMocks();
  destExistsMock.mockResolvedValue(false);

  repos = {
    docMountPoints: {
      findById: jest.fn().mockResolvedValue(makeMount('database')),
      refreshStats: jest.fn().mockResolvedValue(undefined),
    },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
      linkBlobContent: jest.fn().mockResolvedValue({
        link: { id: 'link-1', fileId: 'file-1', lastModified: '2026-03-04T05:06:07.008Z' },
        file: { id: 'file-1' },
        blobId: 'blob-1',
      }),
      update: jest.fn().mockResolvedValue(undefined),
    },
    docMountFolders: { findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
    docMountChunks: { deleteByLinkId: jest.fn().mockResolvedValue(undefined) },
    docMountBlobs: {
      updateExtractedText: jest.fn().mockResolvedValue(true),
      findByMountPointAndPath: jest.fn().mockResolvedValue({ id: 'blob-1' }),
      findByFileId: jest.fn().mockResolvedValue({ id: 'blob-1' }),
    },
  };
  getRepositoriesMock.mockReturnValue(repos);
});

describe('storeMountFile — native-text documents', () => {
  it('routes .md on a database mount to writeDatabaseDocument', async () => {
    writeDocMock.mockResolvedValue({ mtime: 1700000000000 });
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
      id: 'link-1', fileId: 'file-1', sha256: 'abc',
    });

    const result = await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'notes/intro.md',
      data: Buffer.from('# hello', 'utf-8'),
      enqueueEmbedding: false,
    });

    expect(writeDocMock).toHaveBeenCalledWith(MOUNT_ID, 'notes/intro.md', '# hello', undefined, { createOnly: true });
    expect(transcodeMock).not.toHaveBeenCalled();
    expect(result.kind).toBe('document');
    expect(result.fileType).toBe('markdown');
    expect(result.mtime).toBe(1700000000000);
    expect(result.fileId).toBe('file-1');
  });

  it('answers what the store holds when an .svg is written: a blob where the picture was kept as one (#1008)', async () => {
    writeDocMock.mockResolvedValue({ mtime: 5 });
    const write = () => storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'photos/chart.svg',
      data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });

    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
      id: 'link-1', fileId: 'file-1', sha256: 'abc', fileType: 'blob',
    });
    expect(await write()).toMatchObject({
      kind: 'blob', fileType: 'blob', blobId: 'blob-1', linkId: 'link-1', fileId: 'file-1', sha256: 'abc', mtime: 5,
    });
    expect(repos.docMountBlobs.findByFileId).toHaveBeenCalledWith('file-1');

    for (const link of [{ id: 'link-1', fileId: 'file-1', sha256: 'abc', fileType: 'txt' }, null]) {
      repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(link);
      const result = await write();
      expect(result).toMatchObject({ kind: 'document', fileType: 'txt' });
      expect(result).not.toHaveProperty('blobId');
    }
  });

  it('passes expectedMtime through for optimistic concurrency', async () => {
    writeDocMock.mockResolvedValue({ mtime: 2 });
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'a.txt',
      data: Buffer.from('x'),
      expectedMtime: 999,
      force: true,
      enqueueEmbedding: false,
    });
    expect(writeDocMock).toHaveBeenCalledWith(MOUNT_ID, 'a.txt', 'x', 999, {});
  });

  it('throws DEST_EXISTS (error-if-exists) when any file already holds the path and no force (#940)', async () => {
    destExistsMock.mockResolvedValue(true);
    await expect(
      storeMountFile({ mountPointId: MOUNT_ID, relativePath: 'a.md', data: Buffer.from('x') })
    ).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    expect(destExistsMock).toHaveBeenCalledWith(expect.objectContaining({ id: MOUNT_ID }), 'a.md');
    expect(writeDocMock).not.toHaveBeenCalled();
  });

  it('with force, writes over the file at the path', async () => {
    destExistsMock.mockResolvedValue(true);
    writeDocMock.mockResolvedValue({ mtime: 3 });
    await storeMountFile({
      mountPointId: MOUNT_ID, relativePath: 'a.md', data: Buffer.from('x'), force: true, enqueueEmbedding: false,
    });
    expect(writeDocMock).toHaveBeenCalledWith(MOUNT_ID, 'a.md', 'x', undefined, {});
  });

  it('with treatNativeTextAsDocument=false stores native text as a blob', async () => {
    transcodeMock.mockResolvedValue({ data: Buffer.from('x'), storedMimeType: 'text/plain', sizeBytes: 1, sha256: 'sha-x' });
    const result = await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'notes/a.txt',
      data: Buffer.from('x'),
      treatNativeTextAsDocument: false,
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    expect(writeDocMock).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalled();
    expect(result.kind).toBe('blob');
  });
});

describe('storeMountFile — what the caller expects of the path (S8.P3)', () => {
  const write = (relativePath: string, opts: Partial<Parameters<typeof storeMountFile>[0]> = {}) => storeMountFile({
    mountPointId: MOUNT_ID, relativePath, data: Buffer.from('x'), transcodeImages: false, enqueueEmbedding: false, ...opts,
  });
  const passed = () => repos.docMountFileLinks.linkBlobContent.mock.calls.map(([input]: any[]) => ({
    at: input.relativePath, createOnly: input.createOnly, expectedMtime: input.expectedMtime,
  }));

  it('hands an upload\'s precondition to the store, and none for a plain overwrite', async () => {
    await write('a.bin');
    await write('a.bin', { force: true });
    await write('a.bin', { force: true, expectedMtime: 0 });
    await write('a.bin', { collisionStrategy: 'overwrite', expectedMtime: 7 });
    // Without force nothing at the path may be replaced, whatever its age.
    await write('a.bin', { expectedMtime: 7 });
    expect(passed()).toEqual([
      { at: 'a.bin', createOnly: true },
      { at: 'a.bin' },
      { at: 'a.bin', expectedMtime: 0 },
      { at: 'a.bin', expectedMtime: 7 },
      { at: 'a.bin', createOnly: true },
    ]);
  });

  it('turns the store\'s refusals into DEST_EXISTS and CONFLICT, and extracts and announces nothing', async () => {
    repos.docMountFileLinks.linkBlobContent.mockResolvedValueOnce({ pathTaken: true });
    await expect(write('a.pdf')).rejects.toMatchObject({ name: 'FileOpError', code: 'DEST_EXISTS' });
    repos.docMountFileLinks.linkBlobContent.mockResolvedValueOnce({ mtimeConflict: true, currentMtime: 8 });
    await expect(write('a.pdf', { force: true, expectedMtime: 7 })).rejects.toMatchObject({ name: 'FileOpError', code: 'CONFLICT' });

    expect(convertMock).not.toHaveBeenCalled();
    expect(jest.requireMock('@/lib/mount-index/db-store-events').emitDocumentWritten).not.toHaveBeenCalled();
  });

  it('tells a document whose path was taken from a write that failed', async () => {
    const { DatabaseStoreError } = jest.requireMock('@/lib/mount-index/database-store');
    writeDocMock.mockRejectedValueOnce(Object.assign(new DatabaseStoreError(), { code: 'PATH_TAKEN' }));
    await expect(write('a.md')).rejects.toMatchObject({ name: 'FileOpError', code: 'DEST_EXISTS' });
    writeDocMock.mockRejectedValueOnce(new Error('disk full'));
    await expect(write('a.md')).rejects.toThrow('disk full');
  });

  it('goes on to the next free name when the first is taken, and gives every name back', async () => {
    const names = ['a.bin', 'a (2).bin', 'a (3).bin'];
    uniquePathMock.mockImplementation(async (_mp: string, _wanted: string, isReserved: (p: string) => boolean) => names.find((n) => !isReserved(n)));
    repos.docMountFileLinks.linkBlobContent.mockResolvedValueOnce({ pathTaken: true }).mockResolvedValueOnce({ pathTaken: true });

    expect(await write('a.bin', { collisionStrategy: 'unique-suffix' })).toMatchObject({ relativePath: 'a (3).bin' });
    expect(passed()).toEqual(names.map((at) => ({ at, createOnly: true })));

    repos.docMountFileLinks.linkBlobContent.mockResolvedValueOnce({ pathTaken: true }).mockRejectedValueOnce(new Error('disk full'));
    await expect(write('a.bin', { collisionStrategy: 'unique-suffix' })).rejects.toThrow('disk full');
    expect(await write('a.bin', { collisionStrategy: 'unique-suffix' })).toMatchObject({ relativePath: 'a.bin' });
  });

  it('answers the time the store recorded, and not the clock', async () => {
    expect((await write('a.bin')).mtime).toBe(Date.parse('2026-03-04T05:06:07.008Z'));
  });
});

describe('storeMountFile — binary blobs', () => {
  it('transcodes an image and links blob content, rewriting the extension to .webp', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('webp-bytes'), storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'sha-webp',
    });
    const result = await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'images/portrait.png',
      data: Buffer.from('png-bytes'),
      originalMimeType: 'image/png',
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    expect(transcodeMock).toHaveBeenCalledWith(Buffer.from('png-bytes'), 'image/png');
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: 'images/portrait.webp', storedMimeType: 'image/webp' })
    );
    expect(result.kind).toBe('blob');
    expect(result.blobId).toBe('blob-1');
    expect(result.relativePath).toBe('images/portrait.webp');
    expect(result.converted).toBe(true);
  });

  it('reports a WebP re-compressed under its own name as converted, and one kept as it was as not (#1097)', async () => {
    const given = Buffer.from('lossless-bytes');
    const write = () => storeMountFile({
      mountPointId: MOUNT_ID, relativePath: 'images/map.webp', data: given,
      originalMimeType: 'image/webp', collisionStrategy: 'overwrite', enqueueEmbedding: false,
    });

    transcodeMock.mockResolvedValue({
      data: Buffer.from('lossy'), storedMimeType: 'image/webp', sizeBytes: 5, sha256: 'sha-lossy',
    });
    expect(await write()).toMatchObject({ relativePath: 'images/map.webp', sha256: 'sha-lossy', converted: true });

    transcodeMock.mockResolvedValue({
      data: given, storedMimeType: 'image/webp', sizeBytes: given.length, sha256: 'sha-given',
    });
    expect(await write()).toMatchObject({ relativePath: 'images/map.webp', sha256: 'sha-given', converted: false });
  });

  it('error-if-exists refuses a bitmap whose transcoded path (.webp) is already occupied (#396)', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('webp-bytes'), storedMimeType: 'image/webp', sizeBytes: 10, sha256: 'sha-webp',
    });
    destExistsMock.mockImplementation(async (_mp: unknown, p: string) => p === 'images/portrait.webp');
    await expect(storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'images/portrait.png',
      data: Buffer.from('png-bytes'),
      originalMimeType: 'image/png',
      collisionStrategy: 'error-if-exists',
      enqueueEmbedding: false,
    })).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    expect(repos.docMountFileLinks.linkBlobContent).not.toHaveBeenCalled();
    expect(deleteAtDestMock).not.toHaveBeenCalled();
  });

  it('transcodeImages=false stores bytes verbatim', async () => {
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'data/raw.bin',
      data: Buffer.from('rawbytes'),
      originalMimeType: 'application/octet-stream',
      transcodeImages: false,
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    expect(transcodeMock).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledWith(
      expect.objectContaining({ data: Buffer.from('rawbytes') })
    );
  });

  it('an overwrite that names no caption passes none, so the stored one is kept (bug 155)', async () => {
    // The link writer keeps a caption only when `description` is absent; an
    // empty string is an order to clear it.
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'data/raw.bin',
      data: Buffer.from('new bytes'),
      originalMimeType: 'application/octet-stream',
      transcodeImages: false,
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    const passed = repos.docMountFileLinks.linkBlobContent.mock.calls[0][0];
    expect(passed.description).toBeUndefined();
  });

  it('an overwrite leaves the old chunks to the link writer, never deleting them outside the indexing lock', async () => {
    // linkBlobContent retires text and chunks derived from the old bytes in
    // its own transaction; a bare deleteByLinkId beside it was the
    // interleavable delete #400 removed, and dropped chunks of text that was
    // never derived from the bytes (a kept picture's caption, bug 155).
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({ id: 'link-1', fileId: 'f-1', fileType: 'blob' });
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'data/raw.bin',
      data: Buffer.from('new bytes'),
      originalMimeType: 'application/octet-stream',
      transcodeImages: false,
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalledTimes(1);
    expect(repos.docMountChunks.deleteByLinkId).not.toHaveBeenCalled();
  });

  it('passes a caption the caller did give, an empty one included', async () => {
    for (const description of ['A portrait at dusk', '']) {
      repos.docMountFileLinks.linkBlobContent.mockClear();
      await storeMountFile({
        mountPointId: MOUNT_ID,
        relativePath: 'data/raw.bin',
        data: Buffer.from('new bytes'),
        originalMimeType: 'application/octet-stream',
        transcodeImages: false,
        collisionStrategy: 'overwrite',
        enqueueEmbedding: false,
        description,
      });
      expect(repos.docMountFileLinks.linkBlobContent.mock.calls[0][0].description).toBe(description);
    }
  });

  it('extracts text from a PDF and marks the link converted', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('%PDF'), storedMimeType: 'application/pdf', sizeBytes: 4, sha256: 'sha-pdf',
    });
    convertMock.mockResolvedValue('extracted pdf text');
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'docs/report.pdf',
      data: Buffer.from('%PDF'),
      originalMimeType: 'application/pdf',
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    expect(convertMock).toHaveBeenCalledWith(Buffer.from('%PDF'), 'pdf');
    expect(repos.docMountBlobs.updateExtractedText).toHaveBeenCalledWith(
      'blob-1',
      expect.objectContaining({ extractionStatus: 'converted', extractedText: 'extracted pdf text' }),
      'link-1'
    );
  });

  it('extracts an uploaded .md blob\'s own text and indexes it (bug 260)', async () => {
    const md = '# Changelog\n\n- drag ordering';
    transcodeMock.mockResolvedValue({
      data: Buffer.from(md, 'utf-8'), storedMimeType: 'text/markdown', sizeBytes: md.length, sha256: 'sha-md',
    });
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'CHANGELOG.md',
      data: Buffer.from(md, 'utf-8'),
      originalMimeType: 'text/markdown',
      treatNativeTextAsDocument: false,
      collisionStrategy: 'overwrite',
    });
    expect(convertMock).not.toHaveBeenCalled();
    expect(repos.docMountBlobs.updateExtractedText).toHaveBeenCalledWith(
      'blob-1',
      expect.objectContaining({
        extractionStatus: 'converted', extractedText: md,
        conversion: { status: 'converted', error: null, plainTextLength: md.length },
      }),
      'link-1'
    );
    // Never a second write by link id: the link can hold other bytes by then.
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
    expect(reindexMock).toHaveBeenCalledWith(MOUNT_ID, 'CHANGELOG.md', '');
  });

  it('does not index a file whose bytes were replaced while its text was taken', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('old'), storedMimeType: 'text/markdown', sizeBytes: 3, sha256: 'sha-old',
    });
    // What the repository answers when the link holds another blob.
    repos.docMountBlobs.updateExtractedText.mockResolvedValue(false);
    await storeMountFile({
      mountPointId: MOUNT_ID, relativePath: 'a.md', data: Buffer.from('old'),
      treatNativeTextAsDocument: false, collisionStrategy: 'overwrite',
    });
    expect(repos.docMountFileLinks.update).not.toHaveBeenCalled();
    expect(reindexMock).not.toHaveBeenCalled();
  });

  it('stores the file, and does not index it, when its text could not be recorded (S1.P12)', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('old'), storedMimeType: 'text/markdown', sizeBytes: 3, sha256: 'sha-old',
    });
    repos.docMountBlobs.updateExtractedText.mockRejectedValue(new Error('database is locked'));
    await expect(storeMountFile({
      mountPointId: MOUNT_ID, relativePath: 'a.md', data: Buffer.from('old'),
      treatNativeTextAsDocument: false, collisionStrategy: 'overwrite',
    })).resolves.toBeTruthy();
    expect(reindexMock).not.toHaveBeenCalled();
  });

  it('extractText=false leaves an uploaded .md blob unextracted', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('x'), storedMimeType: 'text/markdown', sizeBytes: 1, sha256: 'sha-x',
    });
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'a.md',
      data: Buffer.from('x'),
      treatNativeTextAsDocument: false,
      collisionStrategy: 'overwrite',
      extractText: false,
    });
    expect(repos.docMountBlobs.updateExtractedText).not.toHaveBeenCalled();
    expect(reindexMock).not.toHaveBeenCalled();
  });

  it('never extracts text from an image', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('img'), storedMimeType: 'image/webp', sizeBytes: 3, sha256: 'sha-img',
    });
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'photo.webp',
      data: Buffer.from('img'),
      originalMimeType: 'image/webp',
      collisionStrategy: 'overwrite',
    });
    expect(repos.docMountBlobs.updateExtractedText).not.toHaveBeenCalled();
  });

  it('records an empty upload as failed rather than converted', async () => {
    transcodeMock.mockResolvedValue({
      data: Buffer.from('  \n'), storedMimeType: 'text/plain', sizeBytes: 3, sha256: 'sha-empty',
    });
    await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'empty.txt',
      data: Buffer.from('  \n'),
      treatNativeTextAsDocument: false,
      collisionStrategy: 'overwrite',
    });
    expect(repos.docMountBlobs.updateExtractedText).toHaveBeenCalledWith(
      'blob-1',
      expect.objectContaining({ extractionStatus: 'failed', extractedText: null }),
      'link-1'
    );
    expect(reindexMock).not.toHaveBeenCalled();
  });

  it('uses a unique suffix path under the unique-suffix strategy', async () => {
    transcodeMock.mockResolvedValue({ data: Buffer.from('b'), storedMimeType: 'image/webp', sizeBytes: 1, sha256: 's' });
    uniquePathMock.mockResolvedValue('images/portrait (2).webp');
    const result = await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'images/portrait.webp',
      data: Buffer.from('b'),
      originalMimeType: 'image/webp',
      collisionStrategy: 'unique-suffix',
      enqueueEmbedding: false,
    });
    expect(uniquePathMock).toHaveBeenCalledWith(MOUNT_ID, 'images/portrait.webp', expect.any(Function));
    expect(result.relativePath).toBe('images/portrait (2).webp');
  });

  it('reserves a unique-suffix path so two concurrent writes cannot both take it', async () => {
    transcodeMock.mockResolvedValue({ data: Buffer.from('b'), storedMimeType: 'image/webp', sizeBytes: 1, sha256: 's' });
    // The DB knows of no file at either path; only the reservation can keep
    // the second write off the first one's path.
    uniquePathMock.mockImplementation(async (_mount: string, desired: string, isReserved: (p: string) => boolean) => {
      if (!isReserved(desired)) return desired;
      return desired.replace(/\.webp$/, ' (2).webp');
    });
    let releaseFirst!: () => void;
    const firstLinked = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const link = repos.docMountFileLinks.linkBlobContent as jest.Mock;
    const original = link.getMockImplementation();
    link.mockImplementationOnce(async (args: unknown) => {
      await firstLinked;
      return original!(args);
    });

    const write = () => storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'images/portrait.webp',
      data: Buffer.from('b'),
      originalMimeType: 'image/webp',
      collisionStrategy: 'unique-suffix',
      enqueueEmbedding: false,
    });
    const first = write();
    // Let the first write reach its (held) link call before the second starts.
    await new Promise((resolve) => setImmediate(resolve));
    const second = write();
    await new Promise((resolve) => setImmediate(resolve));
    releaseFirst();

    const [a, b] = await Promise.all([first, second]);
    expect(a.relativePath).toBe('images/portrait.webp');
    expect(b.relativePath).toBe('images/portrait (2).webp');

    // Released once linked: a later write may take the plain path again
    // (the DB, not the reservation, now says whether it is free).
    const third = await write();
    expect(third.relativePath).toBe('images/portrait.webp');
    uniquePathMock.mockReset();
  });
});

describe('storeMountFile — filesystem mounts', () => {
  it('writes bytes to disk via writeFsFileBytes (auto storage)', async () => {
    repos.docMountPoints.findById.mockResolvedValue(makeMount('filesystem'));
    writeFsMock.mockResolvedValue({ sha256: 'sha-fs', sizeBytes: 7, mtime: 123, indexedPath: 'notes/a.txt' });
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({ id: 'l', fileId: 'f', fileType: 'txt' });

    const result = await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'notes/a.txt',
      data: Buffer.from('content'),
    });
    expect(writeFsMock).toHaveBeenCalledWith(expect.objectContaining({ id: MOUNT_ID }), 'notes/a.txt', Buffer.from('content'), { replace: false, createOnly: true });
    expect(writeDocMock).not.toHaveBeenCalled();
    expect(result.kind).toBe('filesystem');
    expect(result.sha256).toBe('sha-fs');
    expect(result.mtime).toBe(123);
  });

  it('assetStorage=database keeps a filesystem-mount upload in the DB blob table', async () => {
    repos.docMountPoints.findById.mockResolvedValue(makeMount('filesystem'));
    transcodeMock.mockResolvedValue({ data: Buffer.from('b'), storedMimeType: 'image/webp', sizeBytes: 1, sha256: 's' });
    const result = await storeMountFile({
      mountPointId: MOUNT_ID,
      relativePath: 'images/p.png',
      data: Buffer.from('b'),
      originalMimeType: 'image/png',
      assetStorage: 'database',
      collisionStrategy: 'overwrite',
      enqueueEmbedding: false,
    });
    expect(writeFsMock).not.toHaveBeenCalled();
    expect(repos.docMountFileLinks.linkBlobContent).toHaveBeenCalled();
    expect(result.kind).toBe('blob');
  });

  it('error-if-exists on a filesystem mount throws when dest exists and no force', async () => {
    repos.docMountPoints.findById.mockResolvedValue(makeMount('filesystem'));
    destExistsMock.mockResolvedValue(true);
    await expect(
      storeMountFile({ mountPointId: MOUNT_ID, relativePath: 'a.txt', data: Buffer.from('x') })
    ).rejects.toBeInstanceOf(FileOpError);
    expect(writeFsMock).not.toHaveBeenCalled();
  });

  // D2 (4.16 bug hunt): force deleted the file first, so a failed write lost it.
  it('error-if-exists + force replaces the file where it stands, never deleting it first', async () => {
    repos.docMountPoints.findById.mockResolvedValue(makeMount('filesystem'));
    destExistsMock.mockResolvedValue(true);
    writeFsMock.mockResolvedValue({ sha256: 's', sizeBytes: 1, mtime: 1, indexedPath: 'a.txt' });
    await storeMountFile({ mountPointId: MOUNT_ID, relativePath: 'a.txt', data: Buffer.from('x'), force: true });
    expect(deleteAtDestMock).not.toHaveBeenCalled();
    expect(writeFsMock).toHaveBeenCalledWith(expect.objectContaining({ id: MOUNT_ID }), 'a.txt', Buffer.from('x'), { replace: true, createOnly: false });
  });
});

describe('storeMountFile — guards', () => {
  it('throws MOUNT_NOT_FOUND for an unknown mount', async () => {
    repos.docMountPoints.findById.mockResolvedValue(null);
    await expect(
      storeMountFile({ mountPointId: 'nope', relativePath: 'a.md', data: Buffer.from('x') })
    ).rejects.toMatchObject({ code: 'MOUNT_NOT_FOUND' });
  });

  it('rejects path traversal', async () => {
    await expect(
      storeMountFile({ mountPointId: MOUNT_ID, relativePath: '../escape.md', data: Buffer.from('x') })
    ).rejects.toMatchObject({ code: 'INVALID_PATH' });
  });
});
