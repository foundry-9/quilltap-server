/**
 * No write into a store that is being converted or is disabled (#424).
 *
 * The Scriptorium greys out its write controls for such a store; the server
 * used to accept the same writes. A file written to a folder store after the
 * converter had read the folder never reached the database store it became,
 * and a write during a deconversion was missing from the folder written out.
 *
 * One table of writer entry points, run against real SQLite and real
 * directories. For a store marked `converting` or `deconverting`, every entry
 * refuses with `FileOpError('CONFLICT')`, naming the store and the reason, and
 * neither the index nor the disk changes. For a disabled store the doors an
 * operator or a character reaches refuse the same way; the database store's
 * own doors, which sit beneath Quilltap's record-keeping, let a disabled store
 * through on purpose and refuse only a conversion.
 */

import os from 'os';
import path from 'path';
import { promises as fs } from 'fs';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { copyFile, deleteFile, linkFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { copyFolder, createFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import {
  copyDatabaseFile,
  createDatabaseFolder,
  deleteDatabaseDocument,
  deleteDatabaseFolder,
  moveDatabaseDocument,
  moveDatabaseFile,
  moveDatabaseFolder,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { deleteDocument, ensureDocument, renameDocument, writeDocument } from '@/lib/documents/core';
import { unlinkFileFromGroup } from '@/lib/mount-index/link-groups';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import type { ResolvedPath } from '@/lib/doc-edit';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));
// Indexing is not the subject; the guard runs before any of it is reached.
jest.mock('@/lib/mount-index/scanner', () => ({
  processMountFile: jest.fn(async () => ({ status: 'unchanged' })),
  createFilesystemFolder: jest.fn(async () => undefined),
  listFilesystemFolders: jest.fn(async () => []),
}));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }));
jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: jest.fn(async () => undefined) }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
  emitDocumentWritten: jest.fn(),
}));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** The stores under test (`T` database-backed, `F` folder-backed) and their healthy neighbours. */
const T = randomUUID();
const O = randomUUID();
const F = randomUUID();
const G = randomUUID();

let db: any;
let links: DocMountFileLinksRepository;
let workDir: string;
let stores: Record<string, DocMountPoint>;

function makeStore(id: string, name: string, mountType: DocMountPoint['mountType'], basePath: string): DocMountPoint {
  return {
    id,
    name,
    basePath,
    mountType,
    storeType: 'documents',
    includePatterns: ['*.md'],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    formerNames: [],
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
  };
}

async function seedDoc(mountPointId: string, relativePath: string, content: string) {
  const dir = path.posix.dirname(relativePath);
  const folderId = dir !== '.' ? await ensureFolderPath(mountPointId, dir) : null;
  await links.linkDocumentContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
}

async function seedDiskFile(mountPointId: string, relativePath: string, content: string) {
  const abs = path.join(stores[mountPointId].basePath, relativePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf-8');
  const stat = await fs.stat(abs);
  await links.linkFilesystemFile({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    fileType: 'markdown',
    sha256: sha(content),
    fileSizeBytes: stat.size,
    lastModified: stat.mtime.toISOString(),
    conversionStatus: 'converted',
    conversionError: null,
    plainTextLength: content.length,
    chunkCount: 0,
  } as never);
}

/** Every index row, and every file on disk under the work directory. */
async function snapshot(): Promise<string> {
  const tables = ['doc_mount_file_links', 'doc_mount_files', 'doc_mount_documents', 'doc_mount_blobs', 'doc_mount_folders', 'doc_mount_chunks'];
  const rows = Object.fromEntries(
    tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]),
  );
  const disk: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        disk[`${path.relative(workDir, full)}/`] = 'dir';
        await walk(full);
      } else {
        disk[path.relative(workDir, full)] = sha(await fs.readFile(full));
      }
    }
  };
  await walk(workDir);
  return JSON.stringify({ rows, disk });
}

/** A resolved path as the doc tools and Document Mode hand one to the core. */
function resolved(mountPointId: string, relativePath: string): ResolvedPath {
  const store = stores[mountPointId];
  const database = store.mountType === 'database';
  return {
    absolutePath: database ? '' : path.join(store.basePath, relativePath),
    scope: 'document_store',
    mountPointId,
    mountPointName: store.name,
    mountType: store.mountType,
    relativePath,
  };
}

type Entry = {
  name: string;
  run: () => Promise<unknown>;
  /**
   * What a merely disabled store answers. The database store's doors let it
   * through (they are beneath Quilltap's own record-keeping); every door an
   * operator or a character reaches refuses.
   */
  whenDisabled: 'refused' | 'allowed';
};

const DATA = Buffer.from('# New\n', 'utf-8');

const ENTRIES: Entry[] = [
  // ── file-ops.ts ──────────────────────────────────────────────────────────
  { name: 'writeFile into the database store', whenDisabled: 'refused', run: () => writeFile({ mountPointId: T, relativePath: 'new.md', data: DATA }) },
  { name: 'writeFile over a file (force) in the database store', whenDisabled: 'refused', run: () => writeFile({ mountPointId: T, relativePath: 'notes/a.md', data: DATA, force: true }) },
  { name: 'writeFile into the folder store', whenDisabled: 'refused', run: () => writeFile({ mountPointId: F, relativePath: 'new.md', data: DATA }) },
  { name: 'copyFile into the database store', whenDisabled: 'refused', run: () => copyFile({ sourceMountPointId: O, sourcePath: 'other.md', destMountPointId: T, destPath: 'copied.md' }) },
  { name: 'copyFile into the folder store', whenDisabled: 'refused', run: () => copyFile({ sourceMountPointId: G, sourcePath: 'g.md', destMountPointId: F, destPath: 'copied.md' }) },
  { name: 'copyFile over a file (force)', whenDisabled: 'refused', run: () => copyFile({ sourceMountPointId: O, sourcePath: 'other.md', destMountPointId: T, destPath: 'notes/a.md', force: true }) },
  { name: 'moveFile into the database store', whenDisabled: 'refused', run: () => moveFile({ sourceMountPointId: O, sourcePath: 'other.md', destMountPointId: T, destPath: 'moved.md' }) },
  { name: 'moveFile out of the database store', whenDisabled: 'refused', run: () => moveFile({ sourceMountPointId: T, sourcePath: 'notes/a.md', destMountPointId: O, destPath: 'taken.md' }) },
  { name: 'moveFile (rename) inside the database store', whenDisabled: 'refused', run: () => moveFile({ sourceMountPointId: T, sourcePath: 'notes/a.md', destMountPointId: T, destPath: 'notes/renamed.md' }) },
  { name: 'moveFile into the folder store', whenDisabled: 'refused', run: () => moveFile({ sourceMountPointId: G, sourcePath: 'g.md', destMountPointId: F, destPath: 'moved.md' }) },
  { name: 'moveFile out of the folder store', whenDisabled: 'refused', run: () => moveFile({ sourceMountPointId: F, sourcePath: 'f/a.md', destMountPointId: G, destPath: 'taken.md' }) },
  { name: 'moveFile from the folder store into a database store', whenDisabled: 'refused', run: () => moveFile({ sourceMountPointId: F, sourcePath: 'f/a.md', destMountPointId: O, destPath: 'taken.md' }) },
  { name: 'linkFile into the database store', whenDisabled: 'refused', run: () => linkFile({ sourceMountPointId: O, sourcePath: 'other.md', destMountPointId: T, destPath: 'linked.md' }) },
  { name: 'linkFile from the database store', whenDisabled: 'refused', run: () => linkFile({ sourceMountPointId: T, sourcePath: 'notes/a.md', destMountPointId: O, destPath: 'linked.md' }) },
  { name: 'linkFile into the folder store', whenDisabled: 'refused', run: () => linkFile({ sourceMountPointId: G, sourcePath: 'g.md', destMountPointId: F, destPath: 'linked.md' }) },
  { name: 'deleteFile in the database store', whenDisabled: 'refused', run: () => deleteFile({ mountPointId: T, relativePath: 'notes/a.md' }) },
  { name: 'deleteFile in the folder store', whenDisabled: 'refused', run: () => deleteFile({ mountPointId: F, relativePath: 'f/a.md' }) },

  // ── store-file.ts: the files PUT, the blobs POST, the bridges, doc_write_blob ──
  { name: 'storeMountFile, a document', whenDisabled: 'refused', run: () => storeMountFile({ mountPointId: T, relativePath: 'put.md', data: DATA }) },
  { name: 'storeMountFile, a document over one that is there', whenDisabled: 'refused', run: () => storeMountFile({ mountPointId: T, relativePath: 'notes/a.md', data: DATA, collisionStrategy: 'overwrite' }) },
  { name: 'storeMountFile, a blob (the writeStoreBlob shape)', whenDisabled: 'refused', run: () => storeMountFile({ mountPointId: T, relativePath: 'pics/p.bin', data: Buffer.from([1, 2, 3]), assetStorage: 'database', treatNativeTextAsDocument: false, collisionStrategy: 'unique-suffix' }) },
  { name: 'storeMountFile into the folder store', whenDisabled: 'refused', run: () => storeMountFile({ mountPointId: F, relativePath: 'put.md', data: DATA }) },

  // ── folder-ops.ts ────────────────────────────────────────────────────────
  { name: 'createFolder in the database store', whenDisabled: 'refused', run: () => createFolder({ mountPointId: T, relativePath: 'fresh' }) },
  { name: 'createFolder in the folder store', whenDisabled: 'refused', run: () => createFolder({ mountPointId: F, relativePath: 'fresh' }) },
  { name: 'deleteFolder (empty) in the database store', whenDisabled: 'refused', run: () => deleteFolder({ mountPointId: T, relativePath: 'empty' }) },
  { name: 'deleteFolder (recursive) in the database store', whenDisabled: 'refused', run: () => deleteFolder({ mountPointId: T, relativePath: 'notes', recursive: true }) },
  { name: 'deleteFolder (recursive) in the folder store', whenDisabled: 'refused', run: () => deleteFolder({ mountPointId: F, relativePath: 'f', recursive: true }) },
  { name: 'moveFolder inside the database store', whenDisabled: 'refused', run: () => moveFolder({ mountPointId: T, fromPath: 'notes', toPath: 'papers' }) },
  { name: 'moveFolder inside the folder store', whenDisabled: 'refused', run: () => moveFolder({ mountPointId: F, fromPath: 'f', toPath: 'h' }) },
  { name: 'moveFolder out of the database store', whenDisabled: 'refused', run: () => moveFolder({ mountPointId: T, fromPath: 'notes', destMountPointId: O, toPath: 'notes' }) },
  { name: 'moveFolder into the database store', whenDisabled: 'refused', run: () => moveFolder({ mountPointId: O, fromPath: 'stuff', destMountPointId: T, toPath: 'stuff' }) },
  { name: 'copyFolder into the database store', whenDisabled: 'refused', run: () => copyFolder({ mountPointId: O, fromPath: 'stuff', destMountPointId: T, toPath: 'stuff' }) },
  { name: 'copyFolder inside the database store', whenDisabled: 'refused', run: () => copyFolder({ mountPointId: T, fromPath: 'notes', toPath: 'notes-2' }) },

  // ── database-store.ts: beneath Quilltap's own writers ────────────────────
  { name: 'writeDatabaseDocument', whenDisabled: 'allowed', run: () => writeDatabaseDocument(T, 'written.md', '# W') },
  { name: 'writeDatabaseDocument over a document', whenDisabled: 'allowed', run: () => writeDatabaseDocument(T, 'notes/a.md', '# changed') },
  { name: 'moveDatabaseFile out of the store', whenDisabled: 'allowed', run: () => moveDatabaseFile({ mountPointId: T, relativePath: 'notes/a.md' }, { mountPointId: O, relativePath: 'taken.md' }) },
  { name: 'moveDatabaseFile into the store', whenDisabled: 'allowed', run: () => moveDatabaseFile({ mountPointId: O, relativePath: 'other.md' }, { mountPointId: T, relativePath: 'moved.md' }) },
  { name: 'moveDatabaseDocument', whenDisabled: 'allowed', run: () => moveDatabaseDocument(T, 'notes/a.md', 'notes/renamed.md') },
  { name: 'copyDatabaseFile into the store', whenDisabled: 'allowed', run: () => copyDatabaseFile({ mountPointId: O, relativePath: 'other.md' }, { mountPointId: T, relativePath: 'copied.md' }, { bindGroup: false }) },
  { name: 'deleteDatabaseDocument', whenDisabled: 'allowed', run: () => deleteDatabaseDocument(T, 'notes/a.md') },
  { name: 'createDatabaseFolder', whenDisabled: 'allowed', run: () => createDatabaseFolder(T, 'fresh') },
  { name: 'deleteDatabaseFolder', whenDisabled: 'allowed', run: () => deleteDatabaseFolder(T, 'empty') },
  { name: 'moveDatabaseFolder', whenDisabled: 'allowed', run: () => moveDatabaseFolder(T, 'notes', 'papers') },

  // ── the document core: the doc tools and Document Mode ───────────────────
  { name: 'writeDocument (database store)', whenDisabled: 'refused', run: () => writeDocument(resolved(T, 'notes/a.md'), '# autosaved') },
  { name: 'writeDocument (folder store)', whenDisabled: 'refused', run: () => writeDocument(resolved(F, 'f/a.md'), '# autosaved') },
  { name: 'ensureDocument (database store)', whenDisabled: 'refused', run: () => ensureDocument(resolved(T, 'Untitled.md')) },
  { name: 'ensureDocument (folder store)', whenDisabled: 'refused', run: () => ensureDocument(resolved(F, 'Untitled.md')) },
  { name: 'renameDocument (database store)', whenDisabled: 'refused', run: () => renameDocument(resolved(T, 'notes/a.md'), resolved(T, 'notes/renamed.md')) },
  { name: 'renameDocument (folder store)', whenDisabled: 'refused', run: () => renameDocument(resolved(F, 'f/a.md'), resolved(F, 'f/renamed.md')) },
  { name: 'deleteDocument (database store)', whenDisabled: 'refused', run: () => deleteDocument(resolved(T, 'notes/a.md')) },
  { name: 'deleteDocument (folder store)', whenDisabled: 'refused', run: () => deleteDocument(resolved(F, 'f/a.md')) },

  // ── link-groups.ts ───────────────────────────────────────────────────────
  { name: 'unlinkFileFromGroup', whenDisabled: 'refused', run: () => unlinkFileFromGroup(T, 'notes/a.md') },
];

async function expectRefused(run: () => Promise<unknown>, reason: RegExp): Promise<void> {
  const before = await snapshot();
  let thrown: unknown;
  try {
    await run();
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(FileOpError);
  expect((thrown as FileOpError).code).toBe('CONFLICT');
  // The message names the store and says why.
  expect((thrown as FileOpError).message).toMatch(/"(Target|Folder)"/);
  expect((thrown as FileOpError).message).toMatch(reason);
  expect(await snapshot()).toBe(before);
}

beforeEach(async () => {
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
  const documents = new DocMountDocumentsRepository();
  const chunks = new DocMountChunksRepository();
  const blobs = new DocMountBlobsRepository();
  // First access mints each table.
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  workDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-write-guard-')));
  await fs.mkdir(path.join(workDir, 'F'));
  await fs.mkdir(path.join(workDir, 'G'));
  stores = {
    [T]: makeStore(T, 'Target', 'database', ''),
    [O]: makeStore(O, 'Other', 'database', ''),
    [F]: makeStore(F, 'Folder', 'filesystem', path.join(workDir, 'F')),
    [G]: makeStore(G, 'Other Folder', 'filesystem', path.join(workDir, 'G')),
  };

  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: links,
    docMountFiles: files,
    docMountFolders: folders,
    docMountDocuments: documents,
    docMountChunks: chunks,
    docMountBlobs: blobs,
    docMountPoints: {
      findById: async (id: string) => (stores[id] ? { ...stores[id] } : null),
      refreshStats: async () => undefined,
    },
  } as never);

  await seedDoc(T, 'notes/a.md', '# A');
  await seedDoc(T, 'notes/b.md', '# B');
  await ensureFolderPath(T, 'empty');
  await seedDoc(O, 'other.md', '# Other');
  await seedDoc(O, 'stuff/s.md', '# S');
  await seedDiskFile(F, 'f/a.md', '# On disk');
  await seedDiskFile(G, 'g.md', '# G');
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(workDir, { recursive: true, force: true });
});

describe.each([
  ['converting', /being converted to a database-backed store/],
  ['deconverting', /being written back to a folder/],
] as const)('a store that is %s', (conversionStatus, reason) => {
  beforeEach(() => {
    stores[T] = { ...stores[T], conversionStatus };
    stores[F] = { ...stores[F], conversionStatus };
  });

  it.each(ENTRIES.map(entry => [entry.name, entry] as const))('refuses %s and changes nothing', async (_name, entry) => {
    await expectRefused(entry.run, reason);
  });

  it('still lets a file be copied out of it: that is a read', async () => {
    const result = await copyFile({ sourceMountPointId: T, sourcePath: 'notes/a.md', destMountPointId: O, destPath: 'copy-of-a.md' });
    expect(result.destPath).toBe('copy-of-a.md');
    expect(await links.findByMountPointAndPath(O, 'copy-of-a.md')).not.toBeNull();
    expect(await links.findByMountPointAndPath(T, 'notes/a.md')).not.toBeNull();
  });

  it('refuses the writers that may write to a disabled store, too', async () => {
    await expectRefused(
      () => storeMountFile({ mountPointId: T, relativePath: 'avatar.bin', data: Buffer.from([1]), assetStorage: 'database', treatNativeTextAsDocument: false, allowDisabledStore: true }),
      reason,
    );
    await expectRefused(() => deleteDocument(resolved(T, 'notes/a.md'), { allowDisabledStore: true }), reason);
    await expectRefused(
      () => renameDocument(resolved(T, 'notes/a.md'), resolved(T, 'notes/c.md'), { allowDisabledStore: true }),
      reason,
    );
  });
});

describe('a store that is disabled', () => {
  const reason = /the store is disabled/;
  beforeEach(() => {
    stores[T] = { ...stores[T], enabled: false };
    stores[F] = { ...stores[F], enabled: false };
  });

  const refused = ENTRIES.filter(entry => entry.whenDisabled === 'refused');
  const allowed = ENTRIES.filter(entry => entry.whenDisabled === 'allowed');

  it.each(refused.map(entry => [entry.name, entry] as const))('refuses %s and changes nothing', async (_name, entry) => {
    await expectRefused(entry.run, reason);
  });

  // Quilltap's own records (a character's vault files, scenarios, summaries)
  // are written through these doors whatever the store's `enabled` flag says.
  it.each(allowed.map(entry => [entry.name, entry] as const))('still takes %s: the door beneath Quilltap\'s own writers', async (_name, entry) => {
    const before = await snapshot();
    await entry.run();
    expect(await snapshot()).not.toBe(before);
  });

  it('takes a blob from a writer that says it may write to a disabled store', async () => {
    const stored = await storeMountFile({
      mountPointId: T,
      relativePath: 'images/avatar.bin',
      data: Buffer.from([1, 2, 3]),
      assetStorage: 'database',
      treatNativeTextAsDocument: false,
      transcodeImages: false,
      extractText: false,
      enqueueEmbedding: false,
      allowDisabledStore: true,
    });
    expect(stored.kind).toBe('blob');
    expect(await links.findByMountPointAndPath(T, 'images/avatar.bin')).not.toBeNull();
  });

  it('lets the document core delete and rename for such a writer', async () => {
    expect(await renameDocument(resolved(T, 'notes/a.md'), resolved(T, 'notes/c.md'), { allowDisabledStore: true })).toEqual({ ok: true });
    expect(await deleteDocument(resolved(T, 'notes/b.md'), { allowDisabledStore: true })).toBe('deleted');
    expect(await links.findByMountPointAndPath(T, 'notes/c.md')).not.toBeNull();
    expect(await links.findByMountPointAndPath(T, 'notes/b.md')).toBeNull();
  });
});

describe('a store that is enabled and idle', () => {
  // The harness is whole: the same calls land when nothing is in the way.
  it('takes a write, a folder and a delete in the database store', async () => {
    await writeFile({ mountPointId: T, relativePath: 'new.md', data: DATA });
    await createFolder({ mountPointId: T, relativePath: 'fresh' });
    await deleteFile({ mountPointId: T, relativePath: 'notes/a.md' });
    await writeDocument(resolved(T, 'notes/b.md'), '# autosaved');
    expect(await links.findByMountPointAndPath(T, 'new.md')).not.toBeNull();
    expect(await links.findByMountPointAndPath(T, 'notes/a.md')).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS c FROM doc_mount_folders WHERE mountPointId = ? AND path = ?').get(T, 'fresh').c).toBe(1);
  });

  it('takes a write in the folder store', async () => {
    await writeFile({ mountPointId: F, relativePath: 'new.md', data: DATA });
    expect(await fs.readFile(path.join(stores[F].basePath, 'new.md'), 'utf-8')).toBe('# New\n');
  });

  it('refuses a recursive folder delete over a file in use, then deletes it with dissociate', async () => {
    const portrait = (await links.findByMountPointAndPath(T, 'notes/a.md'))!.id;
    const ottoline = { id: 'char-1', name: 'Ottoline', defaultImageId: portrait as string | null, avatarOverrides: [] };
    jest.mocked(getRepositories).mockReturnValue({
      ...getRepositories(),
      docMountLinkMeta: { findSubjectsByLinkIds: async () => new Map(), findSubjectsByLinkIdsOrThrow: async () => new Map() },
      chats: { findAll: async () => [] },
      characters: {
        findPictureUsers: async (ids: readonly string[]) => ids.filter((id) => id === ottoline.defaultImageId)
          .map((linkId) => ({ linkId, characterId: ottoline.id, name: ottoline.name, usage: 'default' })),
        update: async (_id: string, patch: object) => Object.assign(ottoline, patch),
      },
    } as never);
    const before = await snapshot();

    await expect(deleteFolder({ mountPointId: T, relativePath: 'notes', recursive: true })).rejects.toMatchObject({
      name: 'FolderInUseError',
      associations: { characters: [{ id: 'char-1', name: 'Ottoline', usage: 'default' }], messages: [] },
    });
    expect(await snapshot()).toBe(before);

    const done = await deleteFolder({ mountPointId: T, relativePath: 'notes', recursive: true, dissociate: true });
    expect(done.deletedFiles).toBe(2);
    expect(ottoline.defaultImageId).toBeNull();
    expect(await links.findByMountPointAndPath(T, 'notes/a.md')).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS c FROM doc_mount_folders WHERE mountPointId = ? AND path = ?').get(T, 'notes').c).toBe(0);
  });

  it('a conversion that ended in an error is not a conversion in progress', async () => {
    stores[T] = { ...stores[T], conversionStatus: 'error' };
    await writeFile({ mountPointId: T, relativePath: 'new.md', data: DATA });
    expect(await links.findByMountPointAndPath(T, 'new.md')).not.toBeNull();
  });
});
