/**
 * @jest-environment node
 *
 * `move-general-doc-files-to-store-v1` (#402): the doc tools' `general` scope
 * is the Quilltap General store now, so the loose files under
 * `files/_general/` are copied into it at the same paths and the originals are
 * moved into `_general/_general_store_archive/`. Nothing is deleted, nothing
 * in the store is overwritten, the earlier migrations' archives and the
 * retired capabilities reports are left alone, and a file a `files` row still
 * stands behind stays where it is.
 *
 * Guards:
 *   - migrations/scripts/move-general-doc-files-to-store-v1.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';
import { createHash } from 'crypto';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  sqliteTableExists: jest.fn(() => true),
  sqliteColumnExists: jest.fn(() => true),
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

jest.mock('../../../lib/paths', () => ({
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));

jest.mock('../../../lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('../../../lib/database/backends/sqlite/mount-index-client', () => ({
  getMountIndexSQLiteClient: jest.fn(() => ({})),
}));

jest.mock('../../../lib/database/config', () => ({
  loadMountIndexConfig: jest.fn(() => ({})),
}));

jest.mock('../../../lib/instance-settings', () => ({
  getGeneralMountPointId: jest.fn(),
}));

jest.mock('../../../lib/mount-index/store-file', () => ({
  storeMountFile: jest.fn(),
}));

jest.mock('../../../lib/mount-index/file-ops', () => ({
  destExists: jest.fn(),
}));

// The store's transcode, stood in for: an image's stored bytes are "webp:" + its bytes.
jest.mock('../../../lib/mount-index/normalize-blob-image', () => ({
  transcodeBlobForStore: jest.fn(async (input: { data: Buffer; mimeType: string }) => {
    const { createHash: hash } = require('crypto');
    const isBitmap = input.mimeType === 'image/png' || input.mimeType === 'image/jpeg';
    const data = isBitmap ? Buffer.concat([Buffer.from('webp:'), input.data]) : input.data;
    return {
      data,
      storedMimeType: isBitmap ? 'image/webp' : input.mimeType,
      sizeBytes: data.length,
      sha256: hash('sha256').update(data).digest('hex'),
    };
  }),
}));

// Hand the test the real driver by absolute path (the jest mapper only
// replaces the bare `better-sqlite3` specifier).
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import { moveGeneralDocFilesToStoreMigration as migration } from '../../../migrations/scripts/move-general-doc-files-to-store-v1';
import { getRepositories } from '../../../lib/repositories/factory';
import { getGeneralMountPointId } from '../../../lib/instance-settings';
import { storeMountFile } from '../../../lib/mount-index/store-file';
import { destExists } from '../../../lib/mount-index/file-ops';
import { FileOpError } from '../../../lib/mount-index/file-op-error';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const GENERAL_STORE = { id: 'mp-general', name: 'Quilltap General', mountType: 'database', enabled: true };

/** The General store, as path → content fingerprint (paths compare NOCASE). */
let storeFiles: Map<string, { relativePath: string; sha256: string }>;
let characters: Array<Record<string, unknown>>;
let tmpDir: string;
let generalDir: string;
let mainDb: any;

function sha(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

function writeGeneral(relativePath: string, content: string): void {
  const abs = path.join(generalDir, ...relativePath.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function generalExists(relativePath: string): boolean {
  return fs.existsSync(path.join(generalDir, ...relativePath.split('/')));
}

function readGeneral(relativePath: string): string {
  return fs.readFileSync(path.join(generalDir, ...relativePath.split('/')), 'utf8');
}

function putInStore(relativePath: string, content: string): void {
  storeFiles.set(relativePath.toLowerCase(), { relativePath, sha256: sha(content) });
}

function filesRow(id: string, storageKey: string, fileStatus: string, linkedTo: unknown[] = []): void {
  mainDb
    .prepare(`INSERT INTO "files" (id, storageKey, fileStatus, linkedTo) VALUES (?, ?, ?, ?)`)
    .run(id, storageKey, fileStatus, JSON.stringify(linkedTo));
}

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-general-to-store-'));
  generalDir = path.join(tmpDir, 'files', '_general');
  fs.mkdirSync(generalDir, { recursive: true });
  (global as Record<string, unknown>).__testFilesDir = path.join(tmpDir, 'files');

  mainDb = new Database(':memory:');
  mainDb.exec(`CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "storageKey" TEXT, "fileStatus" TEXT, "linkedTo" TEXT);`);
  (global as Record<string, unknown>).__testMainDb = mainDb;

  storeFiles = new Map();
  characters = [];

  (getGeneralMountPointId as jest.Mock).mockResolvedValue(GENERAL_STORE.id);
  (getRepositories as jest.Mock).mockReturnValue({
    docMountPoints: {
      findById: jest.fn(async (id: string) => (id === GENERAL_STORE.id ? GENERAL_STORE : null)),
    },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) => storeFiles.get(rel.toLowerCase()) ?? null),
    },
    characters: { findAllRaw: jest.fn(async () => characters) },
  });
  (destExists as jest.Mock).mockImplementation(async (_mp: unknown, rel: string) => storeFiles.has(rel.toLowerCase()));
  (storeMountFile as jest.Mock).mockImplementation(async (input: { relativePath: string; data: Buffer }) => {
    if (storeFiles.has(input.relativePath.toLowerCase())) {
      throw new FileOpError(`Destination already exists: ${input.relativePath}`, 'DEST_EXISTS');
    }
    storeFiles.set(input.relativePath.toLowerCase(), { relativePath: input.relativePath, sha256: sha(input.data) });
    return { mountPointId: GENERAL_STORE.id, relativePath: input.relativePath, kind: 'document' };
  });
});

afterEach(() => {
  mainDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('move-general-doc-files-to-store-v1 shouldRun', () => {
  it('has nothing to do without a _general directory', async () => {
    fs.rmSync(generalDir, { recursive: true, force: true });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('has nothing to do when only archives, cruft and capabilities reports are there', async () => {
    writeGeneral('_uploads_archive/old.png', 'old');
    writeGeneral('story-backgrounds_archive/bg.webp', 'bg');
    writeGeneral('.DS_Store', 'cruft');
    writeGeneral('reports/capabilities-report-2026-01-01.md', '# report');
    fs.mkdirSync(path.join(generalDir, 'Empty Folder'), { recursive: true });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('runs when a loose document is there', async () => {
    writeGeneral('Notes/Amy.md', '# Amy');
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});

describe('move-general-doc-files-to-store-v1 run', () => {
  it('copies each loose file into the store at its path and archives the original', async () => {
    writeGeneral('Notes/Amy.md', '# Amy');
    writeGeneral('ledger.txt', 'one, two');
    writeGeneral('reports/my findings.md', 'not a capabilities report');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(3);
    const writes = (storeMountFile as jest.Mock).mock.calls.map(([input]) => input);
    expect(writes.map((w) => w.relativePath).sort()).toEqual(['Notes/Amy.md', 'ledger.txt', 'reports/my findings.md']);
    for (const w of writes) {
      expect(w.mountPointId).toBe(GENERAL_STORE.id);
      expect(w.collisionStrategy).toBe('error-if-exists');
    }
    expect(storeFiles.get('notes/amy.md')?.sha256).toBe(sha('# Amy'));

    expect(generalExists('Notes/Amy.md')).toBe(false);
    expect(readGeneral('_general_store_archive/Notes/Amy.md')).toBe('# Amy');
    expect(readGeneral('_general_store_archive/ledger.txt')).toBe('one, two');
    expect(readGeneral('_general_store_archive/reports/my findings.md')).toBe('not a capabilities report');
  });

  it('leaves the earlier archives, hidden files and capabilities reports alone', async () => {
    writeGeneral('_uploads_archive/old.png', 'old');
    writeGeneral('_generated_archive/gen.webp', 'gen');
    writeGeneral('Notes/.DS_Store', 'cruft');
    writeGeneral('reports/capabilities-report-2026-01-01.md', '# report');
    writeGeneral('keep.md', 'moved');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect((storeMountFile as jest.Mock).mock.calls.map(([input]) => input.relativePath)).toEqual(['keep.md']);
    expect(readGeneral('_uploads_archive/old.png')).toBe('old');
    expect(readGeneral('_generated_archive/gen.webp')).toBe('gen');
    expect(readGeneral('Notes/.DS_Store')).toBe('cruft');
    expect(readGeneral('reports/capabilities-report-2026-01-01.md')).toBe('# report');
  });

  it('moves a file whose only row is the reconciler orphan, and leaves one a row stands behind', async () => {
    writeGeneral('orphan.md', 'tracked only');
    writeGeneral('linked.png', 'attached to a message');
    writeGeneral('live.md', 'a live row');
    writeGeneral('avatar.webp', 'a character names it');
    filesRow('f-orphan', '_general/orphan.md', 'orphaned');
    filesRow('f-linked', '_general/linked.png', 'orphaned', [{ type: 'message', id: 'm1' }]);
    filesRow('f-live', '_general/live.md', 'ok');
    filesRow('f-avatar', '_general/avatar.webp', 'orphaned');
    characters = [{ defaultImageId: 'f-avatar' }];

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect((storeMountFile as jest.Mock).mock.calls.map(([input]) => input.relativePath)).toEqual(['orphan.md']);
    expect(generalExists('orphan.md')).toBe(false);
    expect(readGeneral('linked.png')).toBe('attached to a message');
    expect(readGeneral('live.md')).toBe('a live row');
    expect(readGeneral('avatar.webp')).toBe('a character names it');
    // Nothing deleted: the rows are untouched.
    expect((mainDb.prepare(`SELECT COUNT(*) AS n FROM "files"`).get() as { n: number }).n).toBe(4);
  });

  it('never overwrites: different content takes a numbered name, the same content counts as already there', async () => {
    writeGeneral('Notes/Amy.md', '# Amy, the disk copy');
    writeGeneral('Notes/Bob.md', '# Bob');
    putInStore('Notes/Amy.md', '# Amy, the store copy');
    putInStore('Notes/Bob.md', '# Bob');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect((storeMountFile as jest.Mock).mock.calls.map(([input]) => input.relativePath)).toEqual(['Notes/Amy (2).md']);
    expect(storeFiles.get('notes/amy.md')?.sha256).toBe(sha('# Amy, the store copy'));
    expect(storeFiles.get('notes/amy (2).md')?.sha256).toBe(sha('# Amy, the disk copy'));
    // Both originals are archived; Bob's copy was already in the store.
    expect(readGeneral('_general_store_archive/Notes/Amy.md')).toBe('# Amy, the disk copy');
    expect(readGeneral('_general_store_archive/Notes/Bob.md')).toBe('# Bob');
    expect(result.message).toMatch(/1 already there/);
  });

  it('takes the next name when the stored path collides after normalization', async () => {
    writeGeneral('picture.png', 'png bytes');
    (storeMountFile as jest.Mock)
      .mockImplementationOnce(async () => {
        throw new FileOpError('Destination already exists: picture.webp', 'DEST_EXISTS');
      });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect((storeMountFile as jest.Mock).mock.calls.map(([input]) => input.relativePath)).toEqual([
      'picture.png',
      'picture (2).png',
    ]);
  });

  // J3: a retry after a failed archive move finds the image it already
  // stored, transcoded, under its .webp name, and only archives it.
  it('counts an image an earlier pass stored as WebP as already there', async () => {
    writeGeneral('pic.png', 'png bytes');
    putInStore('pic.webp', 'webp:png bytes');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(storeMountFile).not.toHaveBeenCalled();
    expect(storeFiles.has('pic (2).webp')).toBe(false);
    expect(readGeneral('_general_store_archive/pic.png')).toBe('png bytes');
    expect(result.message).toMatch(/1 already there/);
  });

  it('still takes a numbered name when the WebP at that name is a different image', async () => {
    writeGeneral('pic.png', 'png bytes');
    putInStore('pic.webp', 'webp:some other picture');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect((storeMountFile as jest.Mock).mock.calls.map(([input]) => input.relativePath)).toEqual(['pic (2).png']);
  });

  it('keeps an earlier archived copy instead of renaming over it', async () => {
    writeGeneral('_general_store_archive/Notes/Amy.md', 'archived before');
    writeGeneral('Notes/Amy.md', 'archived now');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(readGeneral('_general_store_archive/Notes/Amy.md')).toBe('archived before');
    expect(readGeneral('_general_store_archive/Notes/Amy (2).md')).toBe('archived now');
  });

  it('leaves a file it could not copy where it was and reports failure', async () => {
    writeGeneral('a.md', 'a');
    writeGeneral('b.md', 'b');
    (storeMountFile as jest.Mock).mockImplementationOnce(async () => {
      throw new Error('mount index busy');
    });

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(readGeneral('a.md')).toBe('a');
    expect(generalExists('b.md')).toBe(false);
    expect(readGeneral('_general_store_archive/b.md')).toBe('b');
    expect(migration.resumable).toBe(true);
    // The next boot still has work.
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('moves nothing when the Quilltap General store is not set up', async () => {
    writeGeneral('a.md', 'a');
    (getGeneralMountPointId as jest.Mock).mockResolvedValue(null);

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/Quilltap General store is not set up/);
    expect(storeMountFile).not.toHaveBeenCalled();
    expect(readGeneral('a.md')).toBe('a');
  });

  it('moves nothing when the characters cannot be read and rows exist', async () => {
    writeGeneral('a.md', 'a');
    filesRow('f-a', '_general/a.md', 'orphaned');
    (getRepositories as jest.Mock).mockReturnValue({
      ...(getRepositories as jest.Mock)(),
      characters: { findAllRaw: jest.fn(async () => { throw new Error('vault unreadable'); }) },
    });

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(storeMountFile).not.toHaveBeenCalled();
    expect(readGeneral('a.md')).toBe('a');
  });
});
