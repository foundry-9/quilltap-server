/**
 * A folder move carries each link's policy with its path.
 *
 * `Disguises/` is closed to every character by path: a link moved under it
 * is not readable, writable or embedded, and one moved out of it takes its
 * flags from what the file says. `moveLink` re-derives the flags; the folder
 * moves used to rewrite each link's path with a raw `update`, so a folder
 * carried into `Disguises/` left its files open, and one carried out left
 * them closed for good. Both kinds of store are covered.
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas.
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
import { moveDatabaseFolder } from '@/lib/mount-index/database-store';
import { moveFolder } from '@/lib/mount-index/folder-ops';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));
jest.mock('@/lib/mount-index/scanner', () => ({
  processMountFile: jest.fn(async () => ({ status: 'unchanged' })),
  createFilesystemFolder: jest.fn(),
  listFilesystemFolders: jest.fn(async () => []),
}));
jest.mock('@/lib/mount-index/post-write-reindex', () => ({ reindexAfterDatabaseWrite: jest.fn() }));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentDeleted: jest.fn(),
  emitDocumentMoved: jest.fn(),
  emitDocumentWritten: jest.fn(),
}));
jest.mock('@/lib/mount-index/realtime', () => ({ publishMountChange: jest.fn() }));
jest.mock('@/lib/documents/core', () => ({ openDocumentsBeforeMove: jest.fn(async () => ({ ownPath: '', throughLinks: [] })), sweepChatDocumentsAfterFolderMove: jest.fn(async () => 0) }));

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
  throw new Error('folder-move-policy.test: no real SQLite binding available');
}
const Database = loadDriver();

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');

const DB_STORE = randomUUID();
const FS_STORE = randomUUID();
const OPEN_NOTE = '# Masks\nA plain note about masks.';

let db: any;
let base = '';
let links: DocMountFileLinksRepository;

interface Flags { allowCharacterRead: number; allowCharacterWrite: number; allowEmbed: number }
const flagsOf = (linkId: string): Flags =>
  db.prepare('SELECT allowCharacterRead, allowCharacterWrite, allowEmbed FROM doc_mount_file_links WHERE id = ?')
    .get(linkId) as Flags;
const pathOf = (linkId: string): string =>
  (db.prepare('SELECT relativePath FROM doc_mount_file_links WHERE id = ?').get(linkId) as { relativePath: string }).relativePath;

/** A document written at `relativePath`; the write derives its flags from the path. */
async function writeDoc(relativePath: string, content: string) {
  const folderId = await ensureFolderPath(DB_STORE, path.posix.dirname(relativePath));
  const { link } = await links.linkDocumentContent({
    mountPointId: DB_STORE,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
  return link;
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
  const chunks = new DocMountChunksRepository();
  const folders = new DocMountFoldersRepository();
  const documents = new DocMountDocumentsRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await folders.findByMountPointId('seed');
  await documents.findByFileId('seed');
  await chunks.findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');

  base = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-folder-policy-'));

  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: links,
    docMountChunks: chunks,
    docMountFolders: folders,
    docMountDocuments: documents,
    docMountPoints: {
      findById: async (id: string) => {
        if (id === DB_STORE) return { id, name: 'Lore', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' };
        if (id === FS_STORE) return { id, name: 'Notes', mountType: 'filesystem', basePath: base, enabled: true, conversionStatus: 'idle' };
        return null;
      },
    },
  } as never);
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(base, { recursive: true, force: true });
});

describe('moving a folder in a database-backed store', () => {
  it('closes the files of a folder moved into Disguises/', async () => {
    await ensureFolderPath(DB_STORE, 'Disguises');
    const link = await writeDoc('Masks/note.md', OPEN_NOTE);
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });

    await moveDatabaseFolder(DB_STORE, 'Masks', 'Disguises/Masks');

    expect(pathOf(link.id)).toBe('Disguises/Masks/note.md');
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });
  });

  it('re-opens the files of a folder moved out of Disguises/', async () => {
    const link = await writeDoc('Disguises/Masks/note.md', OPEN_NOTE);
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });

    await moveDatabaseFolder(DB_STORE, 'Disguises/Masks', 'Masks');

    expect(pathOf(link.id)).toBe('Masks/note.md');
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });
  });
});

describe('moving a folder in a folder-backed store', () => {
  it('closes the files of a folder moved into Disguises/', async () => {
    await fs.mkdir(path.join(base, 'Masks'), { recursive: true });
    await fs.mkdir(path.join(base, 'Disguises'), { recursive: true });
    await fs.writeFile(path.join(base, 'Masks/portrait.txt'), 'a portrait');
    const link = await links.linkFilesystemFile({
      mountPointId: FS_STORE,
      relativePath: 'Masks/portrait.txt',
      fileName: 'portrait.txt',
      fileType: 'txt',
      sha256: sha('a portrait'),
      fileSizeBytes: 10,
      lastModified: new Date().toISOString(),
    });
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });

    await moveFolder({ mountPointId: FS_STORE, fromPath: 'Masks', toPath: 'Disguises/Masks' });

    await expect(fs.access(path.join(base, 'Disguises/Masks/portrait.txt'))).resolves.toBeUndefined();
    expect(pathOf(link.id)).toBe('Disguises/Masks/portrait.txt');
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });
  });

  it('re-opens the files of a folder moved out of Disguises/', async () => {
    await fs.mkdir(path.join(base, 'Disguises/Masks'), { recursive: true });
    await fs.writeFile(path.join(base, 'Disguises/Masks/portrait.txt'), 'a portrait');
    const link = await links.linkFilesystemFile({
      mountPointId: FS_STORE,
      relativePath: 'Disguises/Masks/portrait.txt',
      fileName: 'portrait.txt',
      fileType: 'txt',
      sha256: sha('a portrait'),
      fileSizeBytes: 10,
      lastModified: new Date().toISOString(),
      allowEmbed: false,
      allowCharacterRead: false,
      allowCharacterWrite: false,
    });

    await moveFolder({ mountPointId: FS_STORE, fromPath: 'Disguises/Masks', toPath: 'Masks' });

    expect(pathOf(link.id)).toBe('Masks/portrait.txt');
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });
  });

  // #429: a folder-backed store keeps no text in the database, so a Markdown
  // file moved out used to keep its closed flags until its bytes changed.
  it('re-opens a Markdown file moved out of Disguises/', async () => {
    await fs.mkdir(path.join(base, 'Disguises'), { recursive: true });
    await fs.writeFile(path.join(base, 'Disguises/x.md'), OPEN_NOTE);
    const link = await links.linkFilesystemFile({
      mountPointId: FS_STORE,
      relativePath: 'Disguises/x.md',
      fileName: 'x.md',
      fileType: 'markdown',
      sha256: sha(OPEN_NOTE),
      fileSizeBytes: Buffer.byteLength(OPEN_NOTE, 'utf-8'),
      lastModified: new Date().toISOString(),
      allowEmbed: false,
      allowCharacterRead: false,
      allowCharacterWrite: false,
    });
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });

    const moved = await links.moveLink(link.id, {
      mountPointId: FS_STORE,
      relativePath: 'Notes/x.md',
      fileName: 'x.md',
      folderId: null,
    });

    expect(moved?.relativePath).toBe('Notes/x.md');
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });
  });

  it('re-opens the Markdown files of a folder moved out of Disguises/', async () => {
    await fs.mkdir(path.join(base, 'Disguises/Masks'), { recursive: true });
    await fs.writeFile(path.join(base, 'Disguises/Masks/note.md'), OPEN_NOTE);
    const link = await links.linkFilesystemFile({
      mountPointId: FS_STORE,
      relativePath: 'Disguises/Masks/note.md',
      fileName: 'note.md',
      fileType: 'markdown',
      sha256: sha(OPEN_NOTE),
      fileSizeBytes: Buffer.byteLength(OPEN_NOTE, 'utf-8'),
      lastModified: new Date().toISOString(),
      allowEmbed: false,
      allowCharacterRead: false,
      allowCharacterWrite: false,
    });

    await moveFolder({ mountPointId: FS_STORE, fromPath: 'Disguises/Masks', toPath: 'Masks' });

    expect(pathOf(link.id)).toBe('Masks/note.md');
    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 1, allowCharacterWrite: 1, allowEmbed: 1 });
    // The file's own frontmatter is applied by a pass of the indexer, now.
    const { processMountFile } = jest.requireMock('@/lib/mount-index/scanner') as { processMountFile: jest.Mock };
    expect(processMountFile).toHaveBeenCalledWith(expect.anything(), path.join(base, 'Masks/note.md'), 'Masks/note.md', { asMarkdown: true });
  });

  it('still closes a Markdown file moved into Disguises/', async () => {
    await fs.mkdir(path.join(base, 'Notes'), { recursive: true });
    await fs.writeFile(path.join(base, 'Notes/x.md'), OPEN_NOTE);
    const link = await links.linkFilesystemFile({
      mountPointId: FS_STORE,
      relativePath: 'Notes/x.md',
      fileName: 'x.md',
      fileType: 'markdown',
      sha256: sha(OPEN_NOTE),
      fileSizeBytes: Buffer.byteLength(OPEN_NOTE, 'utf-8'),
      lastModified: new Date().toISOString(),
    });

    await links.moveLink(link.id, {
      mountPointId: FS_STORE,
      relativePath: 'Disguises/x.md',
      fileName: 'x.md',
      folderId: null,
    });

    expect(flagsOf(link.id)).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });
  });
});
