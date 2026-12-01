/**
 * @jest-environment node
 *
 * The orphan reaper removes a vanished store's links through the same door as
 * every other link delete (`removeMountLinksTx`), so a reaped link takes its
 * chunks with it, a hard-link group left with one member is dissolved, and
 * content no other store links is collected in the same pass rather than
 * waiting for a later sweep.
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas
 * (`generateDDL`), which carry no foreign keys.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { invalidateAll } from '@/lib/mount-index/mount-chunk-cache';
import {
  DocMountFileLinksRepository,
  removeMountLinksTx,
} from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { reapOrphanedStoreChildren } from '@/lib/mount-index/orphan-store-reaper';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// ── Load the real native SQLite driver (not the jest mock alias) ──────────────
function loadDriver() {
  const repoRoot = process.cwd();
  const candidates = [
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
    () => require('better-sqlite3-multiple-ciphers'),
  ];
  for (const candidate of candidates) {
    try {
      const Driver = candidate();
      const probe = new Driver(':memory:');
      const isReal = probe.prepare('SELECT 1').readonly === true;
      probe.close();
      if (isReal) return Driver;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('orphan-store-reaper.test: no real SQLite binding available');
}
const Database = loadDriver();

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

const MP_LIVE = randomUUID();
const MP_GONE = randomUUID();
const SHARED = '# Lore\nThe same words, linked into two stores.';
const PNG = Buffer.from('bytes only the vanished store held');

let db: any;
let links: DocMountFileLinksRepository;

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

async function writeBlob(mountPointId: string, relativePath: string, data: Buffer) {
  const { link } = await links.linkBlobContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream',
    sha256: sha(data),
    data,
    normalizeImages: false,
  });
  return link;
}

function addChunk(linkId: string, mountPointId: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO doc_mount_chunks (id, linkId, mountPointId, chunkIndex, content, tokenCount, createdAt, updatedAt)
     VALUES (?, ?, ?, 0, 'chunk text', 2, ?, ?)`
  ).run(id, linkId, mountPointId, now, now);
  return id;
}

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${sql}`).get(...params) as { c: number }).c;

const groupOf = (linkId: string): string | null =>
  (db.prepare('SELECT linkGroupId FROM doc_mount_file_links WHERE id = ?').get(linkId) as { linkGroupId: string | null })
    .linkGroupId;

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.mocked(invalidateAll).mockClear();

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await new DocMountChunksRepository().findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');

  // Only the live store has a row: MP_GONE was deleted out from under its children.
  db.exec('CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT)');
  db.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?)').run(MP_LIVE, 'Live');
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('reaping a vanished store\'s links', () => {
  it('dissolves a hard-link group the reaped link leaves with one member', async () => {
    const live = await writeDoc(MP_LIVE, 'lore.md', SHARED);
    const dead = await writeDoc(MP_GONE, 'lore.md', SHARED);
    await links.bindLinkGroup(live.id, dead.id);
    expect(groupOf(live.id)).not.toBeNull();

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept.links).toBe(1);
    expect(count('doc_mount_file_links WHERE id = ?', dead.id)).toBe(0);
    // A group of one is not a hard link.
    expect(groupOf(live.id)).toBeNull();
    // The shared content stays: the live store still links it.
    expect(count('doc_mount_files WHERE id = ?', live.fileId)).toBe(1);
    expect(count('doc_mount_documents WHERE fileId = ?', live.fileId)).toBe(1);
  });

  it('collects content only the vanished store held, in the same pass', async () => {
    const live = await writeDoc(MP_LIVE, 'kept.md', SHARED);
    const deadDoc = await writeDoc(MP_GONE, 'gone.md', '# Gone\nOnly the vanished store had this.');
    const deadBlob = await writeBlob(MP_GONE, 'gone.bin', PNG);
    addChunk(deadDoc.id, MP_GONE);

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept).toMatchObject({ links: 2, chunks: 1, documents: 1 });
    expect(count('doc_mount_file_links WHERE mountPointId = ?', MP_GONE)).toBe(0);
    expect(count('doc_mount_chunks')).toBe(0);
    // Content rows and their payload, not left for a later sweep.
    expect(count('doc_mount_files WHERE id IN (?, ?)', deadDoc.fileId, deadBlob.fileId)).toBe(0);
    expect(count('doc_mount_documents WHERE fileId = ?', deadDoc.fileId)).toBe(0);
    expect(count('doc_mount_blobs WHERE fileId = ?', deadBlob.fileId)).toBe(0);
    // The live store is untouched.
    expect(count('doc_mount_file_links WHERE id = ?', live.id)).toBe(1);
    expect(count('doc_mount_documents WHERE fileId = ?', live.fileId)).toBe(1);
  });

  it('leaves everything alone when every store exists', async () => {
    const live = await writeDoc(MP_LIVE, 'kept.md', SHARED);
    addChunk(live.id, MP_LIVE);

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept).toEqual({ links: 0, folders: 0, documents: 0, chunks: 0, chunksRefiled: 0 });
    expect(count('doc_mount_chunks')).toBe(1);
  });
});

describe('cached chunks after a sweep', () => {
  it('are dropped for every store when the sweep removed chunks', async () => {
    const live = await writeDoc(MP_LIVE, 'kept.md', SHARED);
    addChunk(live.id, MP_LIVE);
    addChunk(randomUUID(), MP_LIVE); // its link was deleted long ago

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept.chunks).toBe(1);
    expect(invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('are dropped for every store when the sweep re-filed chunks', async () => {
    db.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?)').run(MP_GONE, 'Back again');
    const moved = await writeDoc(MP_GONE, 'moved.md', SHARED);
    addChunk(moved.id, MP_LIVE); // filed under the store the document left

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept.chunksRefiled).toBe(1);
    expect(invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('are left alone when the sweep touched no chunk', async () => {
    const live = await writeDoc(MP_LIVE, 'kept.md', SHARED);
    addChunk(live.id, MP_LIVE);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO doc_mount_folders (id, mountPointId, parentId, name, path, createdAt, updatedAt)
       VALUES (?, ?, NULL, 'old', 'old', ?, ?)`
    ).run(randomUUID(), MP_GONE, now, now);

    const swept = await links.sweepOrphanedStoreChildren();

    expect(swept.folders).toBe(1);
    expect(invalidateAll).not.toHaveBeenCalled();
  });
});

describe('the backstop arms', () => {
  it('still collect folders, chunks and documents stranded without a link', async () => {
    const live = await writeDoc(MP_LIVE, 'kept.md', SHARED);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO doc_mount_folders (id, mountPointId, parentId, name, path, createdAt, updatedAt)
       VALUES (?, ?, NULL, 'old', 'old', ?, ?)`
    ).run(randomUUID(), MP_GONE, now, now);
    addChunk(randomUUID(), MP_LIVE); // its link was deleted long ago
    const strandedFile = randomUUID();
    db.prepare(
      `INSERT INTO doc_mount_documents (id, fileId, content, contentSha256, plainTextLength, createdAt, updatedAt)
       VALUES (?, ?, 'stranded', ?, 8, ?, ?)`
    ).run(randomUUID(), strandedFile, sha('stranded'), now, now);

    const swept = reapOrphanedStoreChildren(db, removeMountLinksTx);

    expect(swept).toEqual({ links: 0, folders: 1, documents: 1, chunks: 1, chunksRefiled: 0 });
    expect(count('doc_mount_file_links WHERE id = ?', live.id)).toBe(1);
  });

  it('does nothing, and does not throw, on an index that has no stores table', () => {
    db.exec('DROP TABLE doc_mount_points');
    const bare = () => reapOrphanedStoreChildren(db, removeMountLinksTx);
    expect(bare).not.toThrow();
    expect(bare()).toEqual({ links: 0, folders: 0, documents: 0, chunks: 0, chunksRefiled: 0 });
  });
});
