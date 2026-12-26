/**
 * The store browser's file operations meet a database-backed store's own
 * rules (#399), against real SQLite and real directories.
 *
 * `file-ops.ts` used to move, copy and delete a database-backed store's files
 * through the link repository directly, so the browser could do what the
 * document tools refuse:
 *
 *   - rename `x.md` to `x.png`, leaving a text document under an image name;
 *   - delete, move or copy an `Inventory/` or `Tools/` file with no Inventory
 *     title lint;
 *   - move a captioned file between kinds of store and drop its caption.
 *
 * It now goes through `moveDatabaseFile`, `copyDatabaseFile` and
 * `deleteDatabaseDocument` (`database-store.ts`).
 */

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { createHash, randomUUID } from 'crypto';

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
jest.mock('@/lib/mount-index/converters', () => ({
  convertBufferToPlainText: jest.fn(async (bytes: Buffer, fileType: string) =>
    fileType === 'pdf' || fileType === 'docx' ? '' : bytes.toString('utf-8')),
}));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({
  reindexAfterDatabaseWrite: jest.fn(async () => undefined),
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/doc-edit/reindex-file', () => ({ reindexSingleFile: jest.fn(async () => undefined) }));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
  emitDocumentWritten: jest.fn(),
}));
jest.mock('@/lib/documents/core', () => ({ openDocumentsBeforeMove: jest.fn(async () => ({ ownPath: '', throughLinks: [] })), sweepChatDocumentsAfterMove: jest.fn(async () => 0) }));
jest.mock('@/lib/mount-index/normalize-blob-image', () => {
  const { createHash: hash } = jest.requireActual('crypto') as typeof import('crypto');
  return {
    transcodeBlobForStore: jest.fn(async (input: { data: Buffer; mimeType: string }) => ({
      data: input.data,
      storedMimeType: input.mimeType,
      sizeBytes: input.data.length,
      sha256: hash('sha256').update(input.data).digest('hex'),
    })),
    normalizeLinkBlobImage: jest.fn(async (input: unknown) => input),
  };
});
// The lint itself is the Inventory's; here it is only observed.
jest.mock('@/lib/inventory/title-lint-documents', () => ({ lintInventoryDocumentChange: jest.fn() }));

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { copyFile, deleteFile, moveFile, writeFile } from '@/lib/mount-index/file-ops';
import { lintInventoryDocumentChange } from '@/lib/inventory/title-lint-documents';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const lint = jest.mocked(lintInventoryDocumentChange);

const DB_A = randomUUID();
const DB_B = randomUUID();
const FS_A = randomUUID();
const LAMP = JSON.stringify({ id: 'item-lamp', title: 'Brass lamp' });

let db: any;
let links: DocMountFileLinksRepository;
let workDir: string;
let stores: Map<string, DocMountPoint>;

function store(id: string, name: string, overrides: Partial<DocMountPoint>): DocMountPoint {
  return {
    id,
    name,
    basePath: '',
    mountType: 'database',
    storeType: 'documents',
    includePatterns: ['*.md', '*.txt', '*.pdf'],
    excludePatterns: [],
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    ...overrides,
  } as DocMountPoint;
}

async function writeDoc(mountPointId: string, relativePath: string, content: string, fileType: 'markdown' | 'json' = 'markdown') {
  const { link } = await links.linkDocumentContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType,
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
  return link;
}

async function writeBlob(mountPointId: string, relativePath: string, data: Buffer, fileType: 'pdf' | 'blob', description?: string) {
  const { link } = await links.linkBlobContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType,
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: fileType === 'pdf' ? 'application/pdf' : 'image/webp',
    storedMimeType: fileType === 'pdf' ? 'application/pdf' : 'image/webp',
    sha256: sha(data),
    data,
    ...(description ? { description } : {}),
  });
  return link;
}

const linkAt = (mountPointId: string, relativePath: string) =>
  db.prepare('SELECT id, fileId, description FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?')
    .get(mountPointId, relativePath) as { id: string; fileId: string; description: string } | undefined;

const exists = (abs: string) => fs.access(abs).then(() => true, () => false);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});
  lint.mockImplementation(async () => () => undefined);

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  const files = new DocMountFilesRepository();
  const folders = new DocMountFoldersRepository();
  const documents = new DocMountDocumentsRepository();
  const blobs = new DocMountBlobsRepository();
  const chunks = new DocMountChunksRepository();
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-fileops-rules-'));
  stores = new Map([
    [DB_A, store(DB_A, 'Lore', {})],
    [DB_B, store(DB_B, 'Archive', {})],
    [FS_A, store(FS_A, 'Notes', { mountType: 'filesystem', basePath: workDir })],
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

describe('a name that does not suit the content', () => {
  it('refuses renaming a document to an image name, and leaves it where it was', async () => {
    await writeDoc(DB_A, 'x.md', '# Words');

    await expect(
      moveFile({ sourceMountPointId: DB_A, sourcePath: 'x.md', destMountPointId: DB_A, destPath: 'x.png' }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    expect(linkAt(DB_A, 'x.md')).toBeDefined();
    expect(linkAt(DB_A, 'x.png')).toBeUndefined();
  });

  it('refuses giving a picture a text name, by copy as by move', async () => {
    await writeBlob(DB_A, 'lamp.webp', Buffer.from('WEBP picture bytes'), 'blob');

    await expect(
      moveFile({ sourceMountPointId: DB_A, sourcePath: 'lamp.webp', destMountPointId: DB_A, destPath: 'lamp.md' }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(
      copyFile({ sourceMountPointId: DB_A, sourcePath: 'lamp.webp', destMountPointId: DB_B, destPath: 'lamp.md' }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    expect(linkAt(DB_A, 'lamp.webp')).toBeDefined();
    expect(linkAt(DB_B, 'lamp.md')).toBeUndefined();
  });

  it('lets a rename keep a text name of another kind, which then reads as that kind', async () => {
    await writeDoc(DB_A, 'notes.md', '# Words');

    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'notes.md', destMountPointId: DB_A, destPath: 'notes.txt' });

    expect(await links.findByMountPointAndPath(DB_A, 'notes.txt')).toMatchObject({ fileType: 'txt', source: 'database' });
  });
});

describe('the Inventory title lint', () => {
  it('sees a delete from the store browser', async () => {
    await writeDoc(DB_A, 'Inventory/lamp.json', LAMP, 'json');

    await deleteFile({ mountPointId: DB_A, relativePath: 'Inventory/lamp.json' });

    expect(lint).toHaveBeenCalledWith({ kind: 'delete', mountPointId: DB_A, relativePath: 'Inventory/lamp.json' });
    expect(linkAt(DB_A, 'Inventory/lamp.json')).toBeUndefined();
  });

  it('sees a move inside a store, and a refusal leaves the file where it was', async () => {
    await writeDoc(DB_A, 'Inventory/lamp.json', LAMP, 'json');
    lint.mockRejectedValueOnce(new Error('title rejected: "Brass lamp" is taken'));

    await expect(
      moveFile({ sourceMountPointId: DB_A, sourcePath: 'Inventory/lamp.json', destMountPointId: DB_A, destPath: 'Inventory/lantern.json' }),
    ).rejects.toThrow('title rejected');

    expect(lint).toHaveBeenCalledWith({
      kind: 'move', mountPointId: DB_A, fromPath: 'Inventory/lamp.json', toPath: 'Inventory/lantern.json',
    });
    expect(linkAt(DB_A, 'Inventory/lamp.json')).toBeDefined();
    expect(linkAt(DB_A, 'Inventory/lantern.json')).toBeUndefined();
  });

  it('sees a copy arrive in another store, with the text it carries', async () => {
    await writeDoc(DB_A, 'drafts/lamp.json', LAMP, 'json');

    await copyFile({ sourceMountPointId: DB_A, sourcePath: 'drafts/lamp.json', destMountPointId: DB_B, destPath: 'Inventory/lamp.json' });

    expect(lint).toHaveBeenCalledWith({ kind: 'write', mountPointId: DB_B, relativePath: 'Inventory/lamp.json', content: LAMP });
    expect(linkAt(DB_B, 'Inventory/lamp.json')).toBeDefined();
  });

  it('sees a move between stores as the file leaving one and arriving in the other', async () => {
    await writeDoc(DB_A, 'Inventory/lamp.json', LAMP, 'json');

    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'Inventory/lamp.json', destMountPointId: DB_B, destPath: 'Inventory/lamp.json' });

    expect(lint).toHaveBeenCalledWith({ kind: 'delete', mountPointId: DB_A, relativePath: 'Inventory/lamp.json' });
    expect(lint).toHaveBeenCalledWith({ kind: 'write', mountPointId: DB_B, relativePath: 'Inventory/lamp.json', content: LAMP });
  });

  it('is never loaded for a path it does not cover', async () => {
    await writeDoc(DB_A, 'notes.md', '# Words');
    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'notes.md', destMountPointId: DB_A, destPath: 'kept.md' });
    await deleteFile({ mountPointId: DB_A, relativePath: 'kept.md' });
    expect(lint).not.toHaveBeenCalled();
  });
});

describe('a caption on a move between kinds of store', () => {
  it('refuses moving a captioned file into a folder, and leaves it captioned where it was', async () => {
    await writeBlob(DB_A, 'survey.pdf', Buffer.from('%PDF-1.4 survey'), 'pdf', 'The harbour survey, 1924');

    await expect(
      moveFile({ sourceMountPointId: DB_A, sourcePath: 'survey.pdf', destMountPointId: FS_A, destPath: 'survey.pdf' }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    expect(linkAt(DB_A, 'survey.pdf')).toMatchObject({ description: 'The harbour survey, 1924' });
    expect(await exists(path.join(workDir, 'survey.pdf'))).toBe(false);
  });

  it('moves an uncaptioned file into a folder as before', async () => {
    await writeBlob(DB_A, 'survey.pdf', Buffer.from('%PDF-1.4 survey'), 'pdf');

    const result = await moveFile({ sourceMountPointId: DB_A, sourcePath: 'survey.pdf', destMountPointId: FS_A, destPath: 'survey.pdf' });

    expect(result.strategy).toBe('byte-copy');
    expect(await fs.readFile(path.join(workDir, 'survey.pdf'), 'utf-8')).toBe('%PDF-1.4 survey');
    expect(linkAt(DB_A, 'survey.pdf')).toBeUndefined();
  });

  it('carries the caption from a folder into the database', async () => {
    const bytes = Buffer.from('%PDF-1.4 the survey on disk');
    await fs.writeFile(path.join(workDir, 'survey.pdf'), bytes);
    const onDisk = await links.linkFilesystemFile({
      mountPointId: FS_A,
      relativePath: 'survey.pdf',
      fileName: 'survey.pdf',
      fileType: 'pdf',
      sha256: sha(bytes),
      fileSizeBytes: bytes.length,
      lastModified: new Date().toISOString(),
    });
    db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('The survey, captioned on disk', onDisk.id);

    await moveFile({ sourceMountPointId: FS_A, sourcePath: 'survey.pdf', destMountPointId: DB_A, destPath: 'survey.pdf' });

    expect(linkAt(DB_A, 'survey.pdf')).toMatchObject({ description: 'The survey, captioned on disk' });
    expect(await exists(path.join(workDir, 'survey.pdf'))).toBe(false);
  });
});

// A folder store's delete drops the index row and refreshes the store's
// counts itself: the folder watcher used to be the only thing that refreshed
// them, so a store with no watcher running kept the old file count.
describe('a delete in a folder store', () => {
  it('removes the file and its index row, and refreshes the store stats', async () => {
    await writeDoc(DB_A, 'notes.md', '# Words');
    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'notes.md', destMountPointId: FS_A, destPath: 'notes.md' });
    expect(linkAt(FS_A, 'notes.md')).toBeDefined();
    const refreshStats = jest.mocked(getRepositories().docMountPoints.refreshStats);
    refreshStats.mockClear();

    await expect(deleteFile({ mountPointId: FS_A, relativePath: 'notes.md' })).resolves.toMatchObject({ deleted: true });

    expect(linkAt(FS_A, 'notes.md')).toBeUndefined();
    expect(await exists(path.join(workDir, 'notes.md'))).toBe(false);
    expect(refreshStats).toHaveBeenCalledWith(FS_A);
  });
});

// D2 (4.16 bug hunt): a forced write deleted what was at the path and then
// wrote. A write that failed lost the original; one that succeeded minted a
// new link, dropping the old one's id, chunks, caption and policy flags.
describe('a forced write over a file that is there', () => {
  const docText = (mountPointId: string, relativePath: string) =>
    (db.prepare(
      `SELECT d.content FROM doc_mount_file_links l JOIN doc_mount_documents d ON d.fileId = l.fileId
        WHERE l.mountPointId = ? AND l.relativePath = ?`
    ).get(mountPointId, relativePath) as { content: string } | undefined)?.content;

  it('overwrites a database document in place, keeping its link id and caption', async () => {
    const before = await writeDoc(DB_A, 'notes.md', '# Old');
    db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('A caption', before.id);

    await writeFile({ mountPointId: DB_A, relativePath: 'notes.md', data: Buffer.from('# New'), force: true });

    expect(linkAt(DB_A, 'notes.md')).toMatchObject({ id: before.id, description: 'A caption' });
    expect(docText(DB_A, 'notes.md')).toBe('# New');
  });

  it('overwrites a database blob in place, keeping its link id', async () => {
    const before = await writeBlob(DB_A, 'scan.pdf', Buffer.from('%PDF-1.4 old'), 'pdf', 'Scanned');

    await writeFile({ mountPointId: DB_A, relativePath: 'scan.pdf', data: Buffer.from('%PDF-1.4 new'), force: true });

    expect(linkAt(DB_A, 'scan.pdf')).toMatchObject({ id: before.id, description: 'Scanned' });
  });

  it('keeps the original when the write is refused', async () => {
    const before = await writeDoc(DB_A, 'Inventory/lamp.json', LAMP, 'json');
    lint.mockImplementation(async (change: { kind: string }) => {
      if (change.kind === 'write') throw new Error('title rejected: "Inventory" is a kind name');
      return () => undefined;
    });

    await expect(
      writeFile({
        mountPointId: DB_A,
        relativePath: 'Inventory/lamp.json',
        data: Buffer.from(JSON.stringify({ id: 'item-lamp', title: 'Inventory' })),
        force: true,
      }),
    ).rejects.toThrow('title rejected');

    expect(linkAt(DB_A, 'Inventory/lamp.json')?.id).toBe(before.id);
    expect(docText(DB_A, 'Inventory/lamp.json')).toBe(LAMP);
  });

  it('replaces a file on disk in place, keeping its index entry', async () => {
    await writeDoc(DB_A, 'notes.md', '# Old');
    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'notes.md', destMountPointId: FS_A, destPath: 'notes.md' });
    const before = linkAt(FS_A, 'notes.md');
    expect(before).toBeDefined();

    await writeFile({ mountPointId: FS_A, relativePath: 'notes.md', data: Buffer.from('# New'), force: true });

    expect(await fs.readFile(path.join(workDir, 'notes.md'), 'utf-8')).toBe('# New');
    expect(linkAt(FS_A, 'notes.md')?.id).toBe(before!.id);
    // Nothing is left of the staging file.
    expect((await fs.readdir(workDir)).filter(n => n.endsWith('.qtwrite'))).toEqual([]);
  });

  // The failure is made with chmod, which root ignores (a container, a
  // cloud session): there the write succeeds and the case proves nothing.
  const canDenyWrite = process.platform !== 'win32' && process.getuid?.() !== 0;
  (canDenyWrite ? it : it.skip)('keeps the file on disk and its index entry when the write fails', async () => {
    await fs.mkdir(path.join(workDir, 'locked'));
    await writeDoc(DB_A, 'old.md', '# Old');
    await moveFile({ sourceMountPointId: DB_A, sourcePath: 'old.md', destMountPointId: FS_A, destPath: 'locked/old.md' });
    const before = linkAt(FS_A, 'locked/old.md');
    expect(before).toBeDefined();
    // A folder nothing can be written into: the write fails as a full disk would.
    await fs.chmod(path.join(workDir, 'locked'), 0o555);
    try {
      await expect(
        writeFile({ mountPointId: FS_A, relativePath: 'locked/old.md', data: Buffer.from('# New'), force: true }),
      ).rejects.toThrow();
    } finally {
      await fs.chmod(path.join(workDir, 'locked'), 0o755);
    }

    expect(await fs.readFile(path.join(workDir, 'locked/old.md'), 'utf-8')).toBe('# Old');
    expect(linkAt(FS_A, 'locked/old.md')?.id).toBe(before!.id);
  });
});
