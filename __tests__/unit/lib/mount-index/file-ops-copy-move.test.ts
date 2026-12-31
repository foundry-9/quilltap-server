/**
 * The store browser's copy, move and write, against real SQLite and real
 * directories. Each case is something these operations used to get wrong:
 *
 *   - a copy between folders was a hard link, so editing the copy rewrote the
 *     original;
 *   - a move between a folder and the database deleted the source before it
 *     knew the destination was good, and a text file that was not UTF-8 was
 *     mangled on the way in;
 *   - a write into a store whose folder was not there built the missing tree
 *     and reported success;
 *   - a copy inside the database was minted readable by characters whatever
 *     its original's policy said, with no chunks and no caption;
 *   - a move between folders dropped the file's index entry and built a new
 *     one, re-embedding the file and losing its caption;
 *   - a document open in a chat lost its path when the file was renamed;
 *   - an image written into the database is stored as WebP under a `.webp`
 *     name, and the answer named the path and sha that were asked for;
 *   - a large lossless WebP is re-compressed under its own name, and nothing in
 *     the answer said so (#1097).
 */

import path from 'path';
import { fillDiskAt } from '../../../helpers/failing-writes';
import os from 'os';
import fs from 'fs/promises';
import { createHash, randomBytes, randomUUID } from 'crypto';
import sharp from 'sharp';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// Text is its own text; a PDF or DOCX yields none here.
jest.mock('@/lib/mount-index/converters', () => ({
  convertBufferToPlainText: jest.fn(async (bytes: Buffer, fileType: string) =>
    fileType === 'pdf' || fileType === 'docx' ? '' : bytes.toString('utf-8')),
}));

// The chunking pass and the embedding queue are observed, not run.
jest.mock('@/lib/mount-index/post-write-reindex', () => ({
  reindexAfterDatabaseWrite: jest.fn(async () => undefined),
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: jest.fn(async () => undefined) }));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/documents/core', () => ({ openDocumentsBeforeMove: jest.fn(async () => ({ ownPath: '', throughLinks: [] })), sweepChatDocumentsAfterMove: jest.fn(async () => 1) }));

// An image is "converted" by a stand-in: any `image/png` comes back as WebP.
// A WebP goes through the real transcoder, which decides by its bytes.
jest.mock('@/lib/mount-index/normalize-blob-image', () => {
  const { createHash: hash } = jest.requireActual('crypto') as typeof import('crypto');
  const asWebp = (data: Buffer) => Buffer.concat([Buffer.from('WEBP:'), data]);
  return {
    transcodeBlobForStore: jest.fn(async (input: { data: Buffer; mimeType: string }) => {
      if (input.mimeType === 'image/webp') {
        const real = jest.requireActual('@/lib/mount-index/blob-transcode') as typeof import('@/lib/mount-index/blob-transcode');
        return real.transcodeToWebP(input.data, input.mimeType);
      }
      if (input.mimeType !== 'image/png') {
        return {
          data: input.data,
          storedMimeType: input.mimeType,
          sizeBytes: input.data.length,
          sha256: hash('sha256').update(input.data).digest('hex'),
        };
      }
      const data = asWebp(input.data);
      return { data, storedMimeType: 'image/webp', sizeBytes: data.length, sha256: hash('sha256').update(data).digest('hex') };
    }),
    // The pipeline has already converted; the link writer has nothing left to do.
    normalizeLinkBlobImage: jest.fn(async (input: unknown) => input),
  };
});

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { copyFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { LOSSLESS_WEBP_REENCODE_MIN_BYTES } from '@/lib/mount-index/blob-transcode';
import { processMountFile } from '@/lib/mount-index/scanner';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { reindexAfterDatabaseWrite } from '@/lib/mount-index/post-write-reindex';
import { publishMountChange } from '@/lib/mount-index/realtime';
import { sweepChatDocumentsAfterMove } from '@/lib/documents/core';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

const DB_A = randomUUID();
const DB_B = randomUUID();
const FS_A = randomUUID();
const FS_B = randomUUID();

let db: any;
let links: DocMountFileLinksRepository;
let documents: DocMountDocumentsRepository;
let blobs: DocMountBlobsRepository;
let workDir: string;
let stores: Map<string, DocMountPoint>;

function store(id: string, name: string, overrides: Partial<DocMountPoint>): DocMountPoint {
  return {
    id,
    name,
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: ['*.md', '*.txt'],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    ...overrides,
  } as DocMountPoint;
}

async function writeDoc(mountPointId: string, relativePath: string, content: string) {
  const { link } = await links.linkDocumentContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
  return link;
}

async function put(mountPointId: string, relativePath: string, content: string | Buffer): Promise<string> {
  const abs = path.join(stores.get(mountPointId)!.basePath, relativePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

/** A file on disk and in the index, with one chunk standing for its embeddings. */
async function putIndexed(mountPointId: string, relativePath: string, content: string) {
  const abs = await put(mountPointId, relativePath, content);
  await processMountFile(stores.get(mountPointId)!, abs, relativePath);
  const link = linkAt(mountPointId, relativePath)!;
  return { abs, link };
}

const linkAt = (mountPointId: string, relativePath: string) =>
  db.prepare(
    `SELECT id, fileId, relativePath, description, extractedText, chunkCount,
            allowEmbed, allowCharacterRead, allowCharacterWrite, linkGroupId
       FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?`
  ).get(mountPointId, relativePath) as
    | {
        id: string; fileId: string; relativePath: string; description: string; extractedText: string | null;
        chunkCount: number; allowEmbed: number; allowCharacterRead: number; allowCharacterWrite: number;
        linkGroupId: string | null;
      }
    | undefined;

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${sql}`).get(...params) as { c: number }).c;

const exists = (abs: string) => fs.access(abs).then(() => true, () => false);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  const files = new DocMountFilesRepository();
  const folders = new DocMountFoldersRepository();
  documents = new DocMountDocumentsRepository();
  blobs = new DocMountBlobsRepository();
  const chunks = new DocMountChunksRepository();
  // First access mints each table.
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-fileops-'));
  await fs.mkdir(path.join(workDir, 'a'));
  await fs.mkdir(path.join(workDir, 'b'));
  stores = new Map([
    [DB_A, store(DB_A, 'Lore', {})],
    [DB_B, store(DB_B, 'Archive', {})],
    [FS_A, store(FS_A, 'Notes', { mountType: 'filesystem', basePath: path.join(workDir, 'a') })],
    [FS_B, store(FS_B, 'Drafts', { mountType: 'filesystem', basePath: path.join(workDir, 'b') })],
  ]);

  jest.mocked(getRepositories).mockReturnValue({
    docMountPoints: {
      findById: jest.fn(async (id: string) => stores.get(id) ?? null),
      refreshStats: jest.fn(async () => undefined),
      updateLastScanned: jest.fn(async () => undefined),
    },
    docMountFileLinks: links,
    docMountFiles: files,
    docMountFolders: folders,
    docMountDocuments: documents,
    docMountBlobs: blobs,
    docMountChunks: chunks,
  } as never);
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(workDir, { recursive: true, force: true });
});

describe('copy between two folders', () => {
  it('makes a second file, not a second name for the first', async () => {
    const source = await put(FS_A, 'plan.md', 'the plan');

    const result = await copyFile({
      sourceMountPointId: FS_A, sourcePath: 'plan.md', destMountPointId: FS_B, destPath: 'plan.md',
    });

    const copy = path.join(workDir, 'b', 'plan.md');
    expect(result).toMatchObject({ strategy: 'byte-copy', sourceSha256: sha('the plan'), destSha256: sha('the plan') });
    expect((await fs.stat(copy)).ino).not.toBe((await fs.stat(source)).ino);

    await fs.writeFile(copy, 'the copy, edited');
    expect(await fs.readFile(source, 'utf-8')).toBe('the plan');
  });

  it('checks the copy against the file as it is now, not as the index last saw it', async () => {
    const { abs } = await putIndexed(FS_A, 'plan.md', 'first draft');
    await fs.writeFile(abs, 'second draft');

    const result = await copyFile({
      sourceMountPointId: FS_A, sourcePath: 'plan.md', destMountPointId: FS_B, destPath: 'plan.md',
    });

    expect(result.destSha256).toBe(sha('second draft'));
  });
});

describe('a move between a folder and the database', () => {
  it('keeps a text file that is not UTF-8 byte for byte, and only then removes the source', async () => {
    // Latin-1 "café\n". Decoded as UTF-8 the é is replaced, the checksum
    // no longer matches, and the source had already been deleted.
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const source = await put(FS_A, 'menu.txt', latin1);

    const result = await moveFile({
      sourceMountPointId: FS_A, sourcePath: 'menu.txt', destMountPointId: DB_A, destPath: 'menu.txt',
    });

    expect(result).toMatchObject({ destPath: 'menu.txt', sourceSha256: sha(latin1), destSha256: sha(latin1) });
    const stored = linkAt(DB_A, 'menu.txt')!;
    expect((await blobs.readDataByFileId(stored.fileId))!.equals(latin1)).toBe(true);
    expect(await documents.findByFileId(stored.fileId)).toBeNull();
    expect(await exists(source)).toBe(false);
  });

  it('leaves the source where it is when the destination cannot take the file', async () => {
    const doc = await writeDoc(DB_A, 'notes/keep.md', 'do not lose me');
    stores.set(FS_B, store(FS_B, 'Drafts', { mountType: 'filesystem', basePath: path.join(workDir, 'unplugged') }));

    await expect(
      moveFile({ sourceMountPointId: DB_A, sourcePath: 'notes/keep.md', destMountPointId: FS_B, destPath: 'keep.md' }),
    ).rejects.toMatchObject({ name: 'FileOpError', code: 'CONFLICT' });

    expect(linkAt(DB_A, 'notes/keep.md')?.id).toBe(doc.id);
    expect(count('doc_mount_documents')).toBe(1);
  });
});

describe('a write into a store whose folder is not there', () => {
  it('is refused, and does not build the missing folder', async () => {
    const missing = path.join(workDir, 'unplugged');
    stores.set(FS_A, store(FS_A, 'Notes', { mountType: 'filesystem', basePath: missing }));

    await expect(
      writeFile({ mountPointId: FS_A, relativePath: 'deep/inside/note.md', data: Buffer.from('lost') }),
    ).rejects.toMatchObject({ name: 'FileOpError', code: 'CONFLICT' });

    expect(await exists(missing)).toBe(false);
  });
});

describe('a copy inside the database', () => {
  it('carries the policy its original was written under, and is chunked at its new address', async () => {
    const original = await writeDoc(
      DB_A,
      'private/diary.md',
      '---\ncharacter_read: false\ncharacter_write: false\nembed: false\n---\nNot for them.',
    );
    db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('Her diary', original.id);
    expect(linkAt(DB_A, 'private/diary.md')).toMatchObject({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });

    const result = await copyFile({
      sourceMountPointId: DB_A, sourcePath: 'private/diary.md', destMountPointId: DB_B, destPath: 'copies/diary.md',
    });

    expect(result.strategy).toBe('db-link');
    const copy = linkAt(DB_B, 'copies/diary.md')!;
    expect(copy.id).not.toBe(original.id);
    expect(copy).toMatchObject({
      fileId: original.fileId,
      allowCharacterRead: 0,
      allowCharacterWrite: 0,
      allowEmbed: 0,
      description: 'Her diary',
      linkGroupId: null,
    });
    expect(reindexAfterDatabaseWrite).toHaveBeenCalledWith(DB_B, 'copies/diary.md');
  });

  // D2 follow-up: a forced copy deleted the destination and then linked, so
  // the destination's link (id, chunks, caption) was lost, and a copy that
  // failed after the delete lost the file. It now overwrites in place.
  it('overwrites with force in place, keeping the destination link and landing on the shared content row', async () => {
    const original = await writeDoc(DB_A, 'a.md', 'new words');
    const before = await writeDoc(DB_B, 'a.md', 'old words');
    db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('Kept caption', before.id);

    const result = await copyFile({
      sourceMountPointId: DB_A, sourcePath: 'a.md', destMountPointId: DB_B, destPath: 'a.md', force: true,
    });

    expect(result).toMatchObject({ strategy: 'byte-copy', destSha256: sha('new words') });
    expect(linkAt(DB_B, 'a.md')).toMatchObject({ id: before.id, fileId: original.fileId, description: 'Kept caption' });
  });
});

describe('a forced copy onto a folder file that is there', () => {
  it('replaces the file in place, keeping its index entry', async () => {
    await putIndexed(FS_A, 'plan.md', 'the new plan, long enough to chunk');
    const { link: before } = await putIndexed(FS_B, 'plan.md', 'the old plan, long enough to chunk');

    const result = await copyFile({
      sourceMountPointId: FS_A, sourcePath: 'plan.md', destMountPointId: FS_B, destPath: 'plan.md', force: true,
    });

    expect(result).toMatchObject({ strategy: 'byte-copy', destSha256: sha('the new plan, long enough to chunk') });
    expect(await fs.readFile(path.join(workDir, 'b', 'plan.md'), 'utf-8')).toBe('the new plan, long enough to chunk');
    expect(linkAt(FS_B, 'plan.md')?.id).toBe(before.id);
    expect((await fs.readdir(path.join(workDir, 'b'))).filter((n) => n.endsWith('.qtwrite'))).toEqual([]);
  });

  // The folder takes no new file, so the write goes into the old one, and the
  // disk fills up half-way (S8.P12). Root ignores the chmod: there it is a
  // file beside the old one that fails.
  it('keeps the file that was there when the copy cannot be written', async () => {
    await putIndexed(FS_A, 'plan.md', 'the new plan');
    await fillDiskAt('the new plan');
    await fs.mkdir(path.join(workDir, 'b', 'locked'));
    const { link: before } = await putIndexed(FS_B, 'locked/plan.md', 'the old plan');
    await fs.chmod(path.join(workDir, 'b', 'locked'), 0o555);
    try {
      await expect(
        copyFile({
          sourceMountPointId: FS_A, sourcePath: 'plan.md', destMountPointId: FS_B, destPath: 'locked/plan.md', force: true,
        }),
      ).rejects.toMatchObject({ code: 'ENOSPC' });
    } finally {
      await fs.chmod(path.join(workDir, 'b', 'locked'), 0o755);
    }

    expect(await fs.readFile(path.join(workDir, 'b', 'locked', 'plan.md'), 'utf-8')).toBe('the old plan');
    expect(linkAt(FS_B, 'locked/plan.md')?.id).toBe(before.id);
  });
});

describe('a forced write over a picture a Deconvert left indexed (#1032)', () => {
  it('records the new bytes under the same link', async () => {
    const old = Buffer.from('the old picture');
    await put(FS_A, 'art/map.webp', old);
    const before = await links.linkFilesystemFile({
      mountPointId: FS_A, relativePath: 'art/map.webp', fileName: 'map.webp', fileType: 'blob',
      sha256: sha(old), fileSizeBytes: old.length, lastModified: new Date().toISOString(), conversionStatus: 'skipped',
    });
    const next = Buffer.from('another picture altogether');

    await writeFile({ mountPointId: FS_A, relativePath: 'art/map.webp', data: next, force: true });

    expect(await links.findByMountPointAndPath(FS_A, 'art/map.webp')).toMatchObject({
      id: before.id, sha256: sha(next), fileSizeBytes: next.length, conversionStatus: 'skipped',
    });
  });

  it('gives a picture with no entry none', async () => {
    await writeFile({ mountPointId: FS_A, relativePath: 'art/map.webp', data: Buffer.from('a picture') });

    expect(linkAt(FS_A, 'art/map.webp')).toBeUndefined();
  });
});

describe('a move between two folders', () => {
  it('takes the index entry along, chunks and caption with it', async () => {
    const { abs, link } = await putIndexed(FS_A, 'plan.md', 'the plan, long enough to chunk');
    db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('The plan', link.id);
    const chunksBefore = db.prepare('SELECT id FROM doc_mount_chunks WHERE linkId = ?').all(link.id);
    expect(chunksBefore.length).toBeGreaterThan(0);

    const result = await moveFile({
      sourceMountPointId: FS_A, sourcePath: 'plan.md', destMountPointId: FS_B, destPath: 'archive/plan.md',
    });

    expect(result.strategy).toBe('rename');
    expect(await exists(abs)).toBe(false);
    expect(await fs.readFile(path.join(workDir, 'b', 'archive', 'plan.md'), 'utf-8')).toBe('the plan, long enough to chunk');
    expect(linkAt(FS_A, 'plan.md')).toBeUndefined();
    expect(linkAt(FS_B, 'archive/plan.md')).toMatchObject({ id: link.id, description: 'The plan' });
    // The same chunk rows, now filed under the store the file moved to.
    expect(db.prepare('SELECT id, mountPointId FROM doc_mount_chunks WHERE linkId = ?').all(link.id)).toEqual(
      chunksBefore.map((c: { id: string }) => ({ id: c.id, mountPointId: FS_B })),
    );
  });
});

/**
 * A file saved at the destination after the check for a free one and before
 * the bytes land (#1109). Making the destination's folder is the last step
 * between the two, so the other file is written there.
 */
describe('a file that arrives at the destination while an operation is under way', () => {
  const destFile = () => path.join(workDir, 'b', 'harbor.md');

  function arriveAt(abs: string, content: string) {
    const realMkdir = fs.mkdir.bind(fs) as (...args: unknown[]) => Promise<string | undefined>;
    jest.spyOn(fs, 'mkdir').mockImplementation((async (...args: unknown[]) => {
      const made = await realMkdir(...args);
      await fs.writeFile(abs, content);
      return made;
    }) as never);
  }

  it('is not replaced by a move of a text file, whose index entry stays put', async () => {
    const { abs, link } = await putIndexed(FS_A, 'harbor.md', 'my harbor notes');
    arriveAt(destFile(), 'their harbor notes');

    await expect(moveFile({
      sourceMountPointId: FS_A, sourcePath: 'harbor.md', destMountPointId: FS_B, destPath: 'harbor.md',
    })).rejects.toMatchObject({ name: 'FileOpError', code: 'DEST_EXISTS' });

    expect(await fs.readFile(destFile(), 'utf-8')).toBe('their harbor notes');
    expect(await fs.readFile(abs, 'utf-8')).toBe('my harbor notes');
    expect(linkAt(FS_A, 'harbor.md')?.id).toBe(link.id);
    expect(linkAt(FS_B, 'harbor.md')).toBeUndefined();
    expect(sweepChatDocumentsAfterMove).not.toHaveBeenCalled();
  });

  it('is not replaced by a move of a picture', async () => {
    const mine = randomBytes(64);
    const source = await put(FS_A, 'harbor.png', mine);
    const dest = path.join(workDir, 'b', 'harbor.png');
    arriveAt(dest, 'their picture');

    await expect(moveFile({
      sourceMountPointId: FS_A, sourcePath: 'harbor.png', destMountPointId: FS_B, destPath: 'harbor.png',
    })).rejects.toMatchObject({ code: 'DEST_EXISTS' });

    expect(await fs.readFile(dest, 'utf-8')).toBe('their picture');
    expect((await fs.readFile(source)).equals(mine)).toBe(true);
  });

  it('is not replaced by a copy between two folders', async () => {
    await put(FS_A, 'harbor.md', 'my harbor notes');
    arriveAt(destFile(), 'their harbor notes');

    await expect(copyFile({
      sourceMountPointId: FS_A, sourcePath: 'harbor.md', destMountPointId: FS_B, destPath: 'harbor.md',
    })).rejects.toMatchObject({ code: 'DEST_EXISTS' });

    expect(await fs.readFile(destFile(), 'utf-8')).toBe('their harbor notes');
  });

  it('is not replaced by a move or a copy out of the database, and the source stays', async () => {
    const doc = await writeDoc(DB_A, 'harbor.md', 'my harbor notes');
    arriveAt(destFile(), 'their harbor notes');
    const ends = { sourceMountPointId: DB_A, sourcePath: 'harbor.md', destMountPointId: FS_B, destPath: 'harbor.md' };

    await expect(moveFile(ends)).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    await fs.unlink(destFile());
    await expect(copyFile(ends)).rejects.toMatchObject({ code: 'DEST_EXISTS' });

    expect(await fs.readFile(destFile(), 'utf-8')).toBe('their harbor notes');
    expect(linkAt(DB_A, 'harbor.md')?.id).toBe(doc.id);
  });

  it('is not replaced by a write that was not forced, and is by one that was', async () => {
    arriveAt(destFile(), 'their harbor notes');
    const write = { mountPointId: FS_B, relativePath: 'harbor.md', data: Buffer.from('my harbor notes') };

    await expect(writeFile(write)).rejects.toMatchObject({ code: 'DEST_EXISTS' });
    expect(await fs.readFile(destFile(), 'utf-8')).toBe('their harbor notes');

    await fs.unlink(destFile());
    await writeFile({ ...write, force: true });
    expect(await fs.readFile(destFile(), 'utf-8')).toBe('my harbor notes');
  });
});

describe('a move inside one store', () => {
  it('renames a file on disk by letter case only, keeping its index entry', async () => {
    const { link } = await putIndexed(FS_A, 'notes.md', 'the notes');

    await moveFile({ sourceMountPointId: FS_A, sourcePath: 'notes.md', destMountPointId: FS_A, destPath: 'Notes.md' });

    expect(await fs.readdir(path.join(workDir, 'a'))).toEqual(['Notes.md']);
    expect(linkAt(FS_A, 'Notes.md')?.id).toBe(link.id);
  });

  it('tells the open documents where the file went', async () => {
    await writeDoc(DB_A, 'draft.md', 'words');

    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'draft.md', destMountPointId: DB_A, destPath: 'final.md' });

    expect(sweepChatDocumentsAfterMove).toHaveBeenCalledWith({
      scope: 'document_store',
      mountPoint: 'Lore',
      mountPointId: DB_A,
      oldFilePath: 'draft.md',
      newFilePath: 'final.md',
      before: { ownPath: '', throughLinks: [] },
    });
  });

  it('takes them along on a move to another store, re-addressed to that store (#399)', async () => {
    await writeDoc(DB_A, 'draft.md', 'words');

    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'draft.md', destMountPointId: DB_B, destPath: 'drafts/draft.md' });

    // Found by the store the file left, re-addressed to the one it reached.
    expect(sweepChatDocumentsAfterMove).toHaveBeenCalledWith({
      scope: 'document_store',
      mountPoint: 'Lore',
      mountPointId: DB_A,
      oldFilePath: 'draft.md',
      newFilePath: 'drafts/draft.md',
      before: { ownPath: '', throughLinks: [] },
      newMountPointId: DB_B,
    });
  });
});

describe('an image written into the database', () => {
  const png = Buffer.from('not really a PNG, but called one');

  it('answers with the path and sha256 of what was stored', async () => {
    const result = await writeFile({ mountPointId: DB_A, relativePath: 'art/map.png', data: png });

    const stored = Buffer.concat([Buffer.from('WEBP:'), png]);
    expect(result).toMatchObject({ destPath: 'art/map.webp', sha256: sha(stored), sizeBytes: stored.length });
    expect(linkAt(DB_A, 'art/map.png')).toBeUndefined();
    expect(linkAt(DB_A, 'art/map.webp')).toBeDefined();
  });

  it('will not land on the file already at the name it is stored under', async () => {
    await writeFile({ mountPointId: DB_A, relativePath: 'art/map.png', data: png });
    const first = linkAt(DB_A, 'art/map.webp')!;

    await expect(
      writeFile({ mountPointId: DB_A, relativePath: 'art/map.png', data: Buffer.from('another picture') }),
    ).rejects.toMatchObject({ name: 'FileOpError', code: 'DEST_EXISTS' });

    expect(linkAt(DB_A, 'art/map.webp')).toMatchObject({ id: first.id, fileId: first.fileId });
  });

  it('with force, replaces the picture stored under the converted name (#999)', async () => {
    await writeFile({ mountPointId: DB_A, relativePath: 'art/map.png', data: png });
    const before = linkAt(DB_A, 'art/map.webp')!;
    const other = Buffer.from('another picture');

    const result = await writeFile({ mountPointId: DB_A, relativePath: 'art/map.png', data: other, force: true });

    const stored = Buffer.concat([Buffer.from('WEBP:'), other]);
    expect(result).toMatchObject({ destPath: 'art/map.webp', sha256: sha(stored) });
    const after = linkAt(DB_A, 'art/map.webp')!;
    expect(after.id).toBe(before.id);
    expect(await blobs.readDataByFileId(after.fileId)).toEqual(stored);
  });

  it('reports the same for a move, and removes the source once the picture is in', async () => {
    const source = await put(FS_A, 'map.png', png);

    const result = await moveFile({
      sourceMountPointId: FS_A, sourcePath: 'map.png', destMountPointId: DB_A, destPath: 'art/map.png',
    });

    expect(result).toMatchObject({ sourceSha256: sha(png), destPath: 'art/map.webp' });
    expect(result.destSha256).not.toBe(result.sourceSha256);
    expect(result.converted).toBe(true);
    expect(await exists(source)).toBe(false);
  });
});

describe('a WebP written into the database (#1097)', () => {
  /** Noise, so that a lossless encoding stays large. */
  const noise = (width: number, height: number) =>
    sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });
  let large: Buffer;
  let small: Buffer;
  let lossy: Buffer;

  beforeAll(async () => {
    large = await noise(768, 512).webp({ lossless: true }).toBuffer();
    small = await noise(64, 64).webp({ lossless: true }).toBuffer();
    lossy = await noise(1536, 1024).webp({ quality: 90 }).toBuffer();
    expect(large.length).toBeGreaterThanOrEqual(LOSSLESS_WEBP_REENCODE_MIN_BYTES);
    expect(small.length).toBeLessThan(LOSSLESS_WEBP_REENCODE_MIN_BYTES);
    expect(lossy.length).toBeGreaterThanOrEqual(LOSSLESS_WEBP_REENCODE_MIN_BYTES);
  });

  it('a large lossless one is reported as converted by write, copy and move, under the name asked for', async () => {
    const written = await writeFile({ mountPointId: DB_A, relativePath: 'written.webp', data: large });
    expect(written).toMatchObject({ destPath: 'written.webp', converted: true });
    expect(written.sha256).not.toBe(sha(large));
    expect(sha((await blobs.readDataByFileId(linkAt(DB_A, 'written.webp')!.fileId))!)).toBe(written.sha256);

    const source = await put(FS_A, 'map.webp', large);
    const ends = { sourceMountPointId: FS_A, sourcePath: 'map.webp', destMountPointId: DB_A };
    const answer = { sourceSha256: sha(large), destSha256: written.sha256, converted: true };
    expect(await copyFile({ ...ends, destPath: 'copied.webp' })).toMatchObject({ ...answer, destPath: 'copied.webp' });
    expect(await exists(source)).toBe(true);
    expect(await moveFile({ ...ends, destPath: 'moved.webp' })).toMatchObject({ ...answer, destPath: 'moved.webp' });
    expect(await exists(source)).toBe(false);
  });

  it('a forced copy between two database stores reports it too, and a plain one, which only links, does not', async () => {
    // Sync keeps the disk's bytes, so a store can hold a large lossless picture.
    await links.linkBlobContent({
      mountPointId: DB_A, relativePath: 'synced.webp', fileName: 'synced.webp', folderId: null, fileType: 'blob',
      originalFileName: 'synced.webp', originalMimeType: 'image/webp', storedMimeType: 'image/webp',
      sha256: sha(large), data: large, normalizeImages: false,
    });
    await writeFile({ mountPointId: DB_B, relativePath: 'taken.webp', data: small });
    const ends = { sourceMountPointId: DB_A, sourcePath: 'synced.webp', destMountPointId: DB_B };

    const forced = await copyFile({ ...ends, destPath: 'taken.webp', force: true });
    expect(forced).toMatchObject({ strategy: 'byte-copy', destPath: 'taken.webp', sourceSha256: sha(large), converted: true });
    expect(forced.destSha256).not.toBe(sha(large));

    expect(await copyFile({ ...ends, destPath: 'linked.webp' })).toMatchObject({
      strategy: 'db-link', sourceSha256: sha(large), destSha256: sha(large), converted: false,
    });
  });

  it.each(['small', 'lossy'] as const)('a %s one is stored as it is, and not reported as converted', async (kind) => {
    const data = kind === 'small' ? small : lossy;
    expect(await writeFile({ mountPointId: DB_A, relativePath: 'written.webp', data })).toMatchObject({
      destPath: 'written.webp', sha256: sha(data), converted: false,
    });
    await put(FS_A, 'map.webp', data);
    const ends = { sourceMountPointId: FS_A, sourcePath: 'map.webp', destMountPointId: DB_A };
    const answer = { sourceSha256: sha(data), destSha256: sha(data), converted: false };
    expect(await copyFile({ ...ends, destPath: 'copied.webp' })).toMatchObject(answer);
    expect(await moveFile({ ...ends, destPath: 'moved.webp' })).toMatchObject(answer);
  });

  it('a folder keeps a large lossless one byte for byte, and says so', async () => {
    expect(await writeFile({ mountPointId: FS_A, relativePath: 'map.webp', data: large })).toMatchObject({
      sha256: sha(large), converted: false,
    });
  });
});

describe('a hard link in a folder store (#942)', () => {
  const linkAToB = () =>
    linkFile({ sourceMountPointId: FS_A, sourcePath: 'a.md', destMountPointId: FS_A, destPath: 'b.md' });
  const indexedSha = async (relativePath: string) =>
    (await links.findByMountPointAndPath(FS_A, relativePath))?.sha256;

  it('links a file edited since it was indexed, and brings both index entries up to date', async () => {
    const { abs, link } = await putIndexed(FS_A, 'a.md', 'first draft');
    await fs.writeFile(abs, 'second draft, longer');
    const now = sha('second draft, longer');

    const result = await linkAToB();

    expect(result).toMatchObject({
      strategy: 'fs-link', sourceSha256: now, destSha256: now, sizeBytes: 'second draft, longer'.length,
    });
    const twin = path.join(path.dirname(abs), 'b.md');
    expect((await fs.stat(twin)).ino).toBe((await fs.stat(abs)).ino);
    expect(await indexedSha('a.md')).toBe(now);
    expect(await indexedSha('b.md')).toBe(now);
    const source = linkAt(FS_A, 'a.md')!;
    expect(source.id).toBe(link.id);
    expect(source.linkGroupId).toBeTruthy();
    expect(linkAt(FS_A, 'b.md')!.linkGroupId).toBe(source.linkGroupId);
  });

  it('brings the names the source already had up to date too, in every store (#1036)', async () => {
    const { abs } = await putIndexed(FS_A, 'a.md', 'first draft');
    await linkAToB();
    await linkFile({ sourceMountPointId: FS_A, sourcePath: 'a.md', destMountPointId: FS_B, destPath: 'far.md' });
    await fs.writeFile(abs, 'second draft, longer');
    const now = sha('second draft, longer');
    expect(await indexedSha('b.md')).not.toBe(now);
    // As the real one does for a folder store.
    jest.mocked(reindexSingleFile).mockImplementation(async (mountPointId, relativePath, absolutePath) => {
      await processMountFile(stores.get(mountPointId)!, absolutePath, relativePath);
    });
    jest.mocked(publishMountChange).mockClear();

    await linkFile({ sourceMountPointId: FS_A, sourcePath: 'a.md', destMountPointId: FS_A, destPath: 'c.md' });

    expect(await indexedSha('a.md')).toBe(now);
    expect(await indexedSha('b.md')).toBe(now);
    expect(await indexedSha('c.md')).toBe(now);
    expect((await links.findByMountPointAndPath(FS_B, 'far.md'))?.sha256).toBe(now);
    expect(publishMountChange).toHaveBeenCalledWith(FS_B);
  });

  it('indexes and binds a source that was never indexed', async () => {
    await put(FS_A, 'a.md', 'dropped in');

    await linkAToB();

    const source = linkAt(FS_A, 'a.md');
    expect(source?.linkGroupId).toBeTruthy();
    expect(linkAt(FS_A, 'b.md')!.linkGroupId).toBe(source!.linkGroupId);
  });

  it('answers that the source is missing when it is indexed but gone from the disk', async () => {
    const { abs } = await putIndexed(FS_A, 'a.md', 'soon gone');
    await fs.unlink(abs);

    await expect(linkAToB()).rejects.toMatchObject({ code: 'SOURCE_NOT_FOUND' });

    expect(await exists(path.join(path.dirname(abs), 'b.md'))).toBe(false);
  });

  it('refuses a file that arrives at the destination after the check as already there (#1109)', async () => {
    const { abs } = await putIndexed(FS_A, 'a.md', 'mine');
    const twin = path.join(path.dirname(abs), 'b.md');
    const realLink = fs.link.bind(fs);
    jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await fs.writeFile(twin, 'theirs');
      await realLink(from, to);
    });

    await expect(linkAToB()).rejects.toMatchObject({
      name: 'FileOpError', code: 'DEST_EXISTS', message: 'Destination already exists: b.md. Link will not overwrite.',
    });

    expect(await fs.readFile(twin, 'utf-8')).toBe('theirs');
    expect(await fs.readFile(abs, 'utf-8')).toBe('mine');
    expect(linkAt(FS_A, 'b.md')).toBeUndefined();
  });

  it('leaves no link behind when it reports a mismatch', async () => {
    const { abs } = await putIndexed(FS_A, 'a.md', 'first draft');
    const twin = path.join(path.dirname(abs), 'b.md');
    // Rewritten between the read of the source and the check of the link.
    const realLink = fs.link.bind(fs);
    jest.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      await realLink(from, to);
      await fs.writeFile(abs, 'rewritten meanwhile');
    });

    await expect(linkAToB()).rejects.toMatchObject({ code: 'VERIFY_FAILED' });

    expect(await exists(twin)).toBe(false);
    expect(await exists(abs)).toBe(true);
    expect(linkAt(FS_A, 'b.md')).toBeUndefined();
  });
});
