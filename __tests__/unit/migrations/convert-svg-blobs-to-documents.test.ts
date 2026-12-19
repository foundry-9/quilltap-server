/**
 * `convert-svg-blobs-to-documents-v1` (#768): a standalone `.svg` blob in a
 * database-backed store whose bytes are UTF-8 XML within the 1 MB cap is
 * re-stored at its path, through `storeMountFile`, as a text document with the
 * same bytes. One that is not UTF-8, or too large, stays a blob. `shouldRun`
 * answers only while a convertible SVG is left, so the migration settles once
 * the rest are pictures.
 *
 * Guards:
 *   - migrations/scripts/convert-svg-blobs-to-documents-v1.ts
 */

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  openMountIndexDbIfPresent: jest.fn(() => (global as Record<string, unknown>).__testMountDb ?? null),
}));

jest.mock('../../../lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('../../../migrations/lib/mount-index-repositories', () => ({
  openMountIndexForRepositories: jest.fn(async () => ({ ok: true })),
}));

jest.mock('../../../lib/mount-index/store-file', () => ({
  storeMountFile: jest.fn(),
}));

// Hand the test the real driver by absolute path (the jest mapper only
// replaces the bare `better-sqlite3` specifier).
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import Database from 'better-sqlite3';
import { convertSvgBlobsToDocumentsMigration as migration } from '../../../migrations/scripts/convert-svg-blobs-to-documents-v1';
import { getRepositories } from '../../../lib/repositories/factory';
import { storeMountFile } from '../../../lib/mount-index/store-file';

const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>\n');
const NOT_UTF8 = Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe, 0xe9]), Buffer.from('</svg>')]);

type Blob = { id: string; relativePath: string; data: Buffer };

/** A mount index with one database store, one folder store and the given blobs. */
function seedMountDb(blobs: Array<Blob & { mountPointId: string }>) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, mountType TEXT);
    CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT);
    CREATE TABLE doc_mount_blobs (id TEXT PRIMARY KEY, fileId TEXT, data BLOB);
    INSERT INTO doc_mount_points VALUES ('db', 'database'), ('fs', 'filesystem');
  `);
  for (const blob of blobs) {
    db.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?)').run(`link-${blob.id}`, `file-${blob.id}`, blob.mountPointId, blob.relativePath);
    db.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?, ?)').run(blob.id, `file-${blob.id}`, blob.data);
  }
  // The migration closes what it opens; keep the in-memory one alive across calls.
  const close = db.close.bind(db);
  (db as unknown as { close: () => void }).close = () => undefined;
  return { db, close };
}

function reposWith(blobs: Blob[]) {
  const byId = new Map(blobs.map((b) => [b.id, b.data]));
  return {
    docMountPoints: {
      findAll: jest.fn(async () => [
        { id: 'db', mountType: 'database' },
        { id: 'fs', mountType: 'filesystem' },
      ]),
    },
    docMountBlobs: {
      listByMountPoint: jest.fn(async (id: string) =>
        id === 'db' ? blobs.map((b) => ({ id: b.id, relativePath: b.relativePath })) : [],
      ),
      readData: jest.fn(async (id: string) => byId.get(id) ?? null),
    },
  };
}

afterEach(() => {
  jest.clearAllMocks();
  delete (global as Record<string, unknown>).__testMountDb;
});

describe('shouldRun', () => {
  it('answers yes for a convertible SVG blob in a database store', async () => {
    const { db, close } = seedMountDb([{ id: 'b1', mountPointId: 'db', relativePath: 'art/logo.svg', data: SVG }]);
    (global as Record<string, unknown>).__testMountDb = db;
    await expect(migration.shouldRun()).resolves.toBe(true);
    close();
  });

  it('answers no when the only SVGs are not text, are in a folder store, or there is no mount index', async () => {
    const { db, close } = seedMountDb([
      { id: 'b1', mountPointId: 'db', relativePath: 'art/odd.svg', data: NOT_UTF8 },
      { id: 'b2', mountPointId: 'fs', relativePath: 'art/logo.svg', data: SVG },
      { id: 'b3', mountPointId: 'db', relativePath: 'art/photo.png', data: SVG },
    ]);
    (global as Record<string, unknown>).__testMountDb = db;
    await expect(migration.shouldRun()).resolves.toBe(false);
    close();
    delete (global as Record<string, unknown>).__testMountDb;
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('answers no, without throwing, when the tables are not there', async () => {
    const db = new Database(':memory:');
    (global as Record<string, unknown>).__testMountDb = db;
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});

describe('run', () => {
  it('re-stores a valid SVG blob as a document with the same bytes and leaves a non-UTF-8 one a blob', async () => {
    const blobs: Blob[] = [
      { id: 'good', relativePath: 'art/logo.svg', data: SVG },
      { id: 'odd', relativePath: 'art/odd.svg', data: NOT_UTF8 },
      { id: 'png', relativePath: 'art/photo.webp', data: Buffer.from('RIFF') },
    ];
    (getRepositories as jest.Mock).mockReturnValue(reposWith(blobs));
    (storeMountFile as jest.Mock).mockResolvedValue({ kind: 'document', relativePath: 'art/logo.svg', linkId: 'link-good' });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(storeMountFile).toHaveBeenCalledTimes(1);
    const call = (storeMountFile as jest.Mock).mock.calls[0][0];
    expect(call).toMatchObject({
      mountPointId: 'db',
      relativePath: 'art/logo.svg',
      collisionStrategy: 'overwrite',
      allowDisabledStore: true,
    });
    expect(Buffer.compare(call.data, SVG)).toBe(0);
    expect(result.message).toContain('left 1 as blobs');
  });

  it('reports a failure, and so defers to the next boot, when a store refuses the write', async () => {
    (getRepositories as jest.Mock).mockReturnValue(reposWith([{ id: 'good', relativePath: 'logo.svg', data: SVG }]));
    (storeMountFile as jest.Mock).mockRejectedValue(new Error('The store is being converted'));

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.itemsAffected).toBe(0);
    expect(migration.resumable).toBe(true);
  });
});
