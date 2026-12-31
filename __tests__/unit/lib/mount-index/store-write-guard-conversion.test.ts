/**
 * The conversions run to the end while every other writer is turned away.
 *
 * A store is marked `converting` / `deconverting` for as long as its bytes are
 * moving, and for that whole time the writers' guard refuses it (#424). The
 * conversions themselves write through the link repository, beneath every
 * guarded door, so the mark does not stop them. This runs the real
 * `convertStoreToDatabase` and `deconvertStoreToFilesystem` (`store-admin.ts`
 * over `conversion.ts`) against real SQLite and a real directory, over a store
 * row whose status is the one the conversion itself set. Only the scan a
 * deconversion finishes with is stood in for, and it is used to show that a
 * writer arriving at that moment is refused.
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
import { convertStoreToDatabase, deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { writeFile } from '@/lib/mount-index/file-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});
jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));
jest.mock('@/lib/mount-index/persistent-target', () => ({
  assertPersistentTarget: jest.fn(async () => undefined),
}));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/characters/vault/scaffold', () => ({ scaffoldCharacterMount: jest.fn(async () => undefined) }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/watcher', () => ({
  attachMountPoint: jest.fn(async () => undefined),
  detachMountPoint: jest.fn(async () => undefined),
  refreshMountPoint: jest.fn(async () => undefined),
}));
jest.mock('@/lib/mount-index/scanner', () => ({
  scanMountPoint: jest.fn(),
  processMountFile: jest.fn(async () => ({ status: 'unchanged' })),
}));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
  emitDocumentWritten: jest.fn(),
}));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const MP = randomUUID();

let db: any;
let links: DocMountFileLinksRepository;
let documents: DocMountDocumentsRepository;
let workDir: string;
let row: DocMountPoint;
/** Every conversion status the store row has carried, in order. */
let statuses: string[];

const mid = () => row.conversionStatus === 'converting' || row.conversionStatus === 'deconverting';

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
  documents = new DocMountDocumentsRepository();
  const chunks = new DocMountChunksRepository();
  const blobs = new DocMountBlobsRepository();
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  workDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'qt-guard-convert-')));
  statuses = [];
  row = {
    id: MP,
    name: 'Lore',
    basePath: '',
    mountType: 'database',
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

  // The store row, with the claim as the repository's one conditional UPDATE.
  const docMountPoints = {
    findById: async (id: string) => (id === MP ? { ...row } : null),
    update: async (_id: string, patch: Partial<DocMountPoint>) => {
      row = { ...row, ...patch } as DocMountPoint;
      return { ...row };
    },
    beginConversion: async (_id: string, status: 'converting' | 'deconverting') => {
      if (mid() || row.scanStatus === 'scanning') return false;
      row = { ...row, conversionStatus: status };
      statuses.push(status);
      return true;
    },
    updateConversionStatus: async (_id: string, status: DocMountPoint['conversionStatus']) => {
      row = { ...row, conversionStatus: status };
      statuses.push(status);
    },
    refreshStats: async () => undefined,
  };

  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: links,
    docMountFiles: files,
    docMountFolders: folders,
    docMountDocuments: documents,
    docMountChunks: chunks,
    docMountBlobs: blobs,
    docMountPoints,
    // The store is nobody's.
    characters: { findByStorePointerRawOrThrow: async () => null },
    projects: { findByStorePointerRawOrThrow: async () => null },
    groups: { findByStorePointerRawOrThrow: async () => null },
  } as never);
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(workDir, { recursive: true, force: true });
});

async function seedDocument(relativePath: string, content: string) {
  await links.linkDocumentContent({
    mountPointId: MP,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
}

describe('database → folder', () => {
  it('completes while the store is marked deconverting, and a writer arriving meanwhile is refused', async () => {
    await seedDocument('notes/a.md', '# A');
    await seedDocument('b.md', '# B');
    const target = path.join(workDir, 'out');

    // The scan is the conversion's last step before it clears the mark: the
    // store is still claimed, and by now folder-backed.
    let refusedDuringConversion: unknown;
    let statusDuringScan: string | undefined;
    jest.mocked(scanMountPoint).mockImplementation(async (mp) => {
      statusDuringScan = row.conversionStatus;
      try {
        await writeFile({ mountPointId: MP, relativePath: 'late.md', data: Buffer.from('# late') });
      } catch (err) {
        refusedDuringConversion = err;
      }
      return { mountPointId: mp.id, filesScanned: 2, filesNew: 0, filesModified: 0, filesDeleted: 0, filesInCloud: 0, chunksCreated: 0, errors: [] } as never;
    });

    const result = await deconvertStoreToFilesystem(MP, target);

    expect(result.deconvertResult).toMatchObject({ filesWritten: 2, errors: [] });
    expect(statuses).toEqual(['deconverting', 'idle']);
    expect(row.mountType).toBe('filesystem');
    expect(await fs.readFile(path.join(target, 'notes/a.md'), 'utf-8')).toBe('# A');
    expect(await fs.readFile(path.join(target, 'b.md'), 'utf-8')).toBe('# B');
    // Both links were re-pointed at the disk, by the conversion's own writes.
    const sources = db.prepare(
      `SELECT f.source FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId WHERE l.mountPointId = ?`,
    ).all(MP).map((r: { source: string }) => r.source);
    expect(sources).toEqual(['filesystem', 'filesystem']);

    expect(statusDuringScan).toBe('deconverting');
    expect(refusedDuringConversion).toBeInstanceOf(FileOpError);
    expect((refusedDuringConversion as FileOpError).code).toBe('CONFLICT');
    expect((refusedDuringConversion as FileOpError).message).toContain('being written back to a folder');
    await expect(fs.access(path.join(target, 'late.md'))).rejects.toThrow();

    // The mark is gone, and so is the refusal.
    await writeFile({ mountPointId: MP, relativePath: 'after.md', data: Buffer.from('# after') });
    expect(await fs.readFile(path.join(target, 'after.md'), 'utf-8')).toBe('# after');
  });

  it('refuses a write to the database copy while its files are being written out', async () => {
    await seedDocument('a.md', '# A');
    row = { ...row, conversionStatus: 'deconverting' };

    await expect(writeDatabaseDocument(MP, 'late.md', '# late')).rejects.toMatchObject({
      name: 'StoreShutError',
      code: 'CONFLICT',
    });
    expect(await documents.findByMountPointAndPath(MP, 'late.md')).toBeNull();
  });
});

describe('folder → database', () => {
  it('completes while the store is marked converting', async () => {
    const base = path.join(workDir, 'folder');
    await fs.mkdir(path.join(base, 'notes'), { recursive: true });
    const onDisk: Array<[string, string]> = [['notes/a.md', '# A on disk'], ['b.md', '# B on disk']];
    for (const [relativePath, content] of onDisk) {
      await fs.writeFile(path.join(base, relativePath), content, 'utf-8');
      await links.linkFilesystemFile({
        mountPointId: MP,
        relativePath,
        fileName: path.posix.basename(relativePath),
        fileType: 'markdown',
        sha256: sha(content),
        fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
        lastModified: new Date().toISOString(),
        conversionStatus: 'converted',
        conversionError: null,
        plainTextLength: content.length,
        chunkCount: 0,
      } as never);
    }
    row = { ...row, mountType: 'filesystem', basePath: base };

    const result = await convertStoreToDatabase(MP);

    expect(result.convertResult).toMatchObject({ filesMigrated: 2, documentsWritten: 2, errors: [] });
    expect(statuses).toEqual(['converting', 'idle']);
    expect(row.mountType).toBe('database');
    expect((await documents.findByMountPointAndPath(MP, 'notes/a.md'))?.content).toBe('# A on disk');
    expect((await documents.findByMountPointAndPath(MP, 'b.md'))?.content).toBe('# B on disk');

    // Idle again: the database store takes a write.
    await writeDatabaseDocument(MP, 'after.md', '# after');
    expect((await documents.findByMountPointAndPath(MP, 'after.md'))?.content).toBe('# after');
  });

  it('refuses a file written into the folder while it is being read', async () => {
    const base = path.join(workDir, 'folder');
    await fs.mkdir(base, { recursive: true });
    row = { ...row, mountType: 'filesystem', basePath: base, conversionStatus: 'converting' };

    await expect(writeFile({ mountPointId: MP, relativePath: 'late.md', data: Buffer.from('# late') })).rejects.toMatchObject({
      name: 'StoreShutError',
      code: 'CONFLICT',
    });
    await expect(fs.access(path.join(base, 'late.md'))).rejects.toThrow();
  });
});
