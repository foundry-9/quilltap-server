/**
 * `convert-svg-blobs-to-documents-v1` (#768): a standalone `.svg` blob in a
 * database-backed store whose bytes are UTF-8 XML within the 1 MB cap is
 * re-stored at its path, through `storeMountFile`, as a text document with the
 * same bytes. One that is not UTF-8, or too large, stays a blob, and so does a
 * picture kept in an album, whose record is the link's `extractedText` (a
 * document write clears it), with its hard links. `shouldRun` answers only while a convertible SVG is left, so the migration settles once
 * the rest are pictures.
 *
 * Guards:
 *   - migrations/scripts/convert-svg-blobs-to-documents-v1.ts
 *
 * The same rules over a real instance's rows:
 * `__tests__/integration/migrations/convert-svg-blobs-to-documents.integration.test.ts`.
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
import { logger } from '../../../migrations/lib/logger';
import { getRepositories } from '../../../lib/repositories/factory';
import { storeMountFile } from '../../../lib/mount-index/store-file';

const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>\n');
const NOT_UTF8 = Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe, 0xe9]), Buffer.from('</svg>')]);

type Blob = { id: string; relativePath: string; data: Buffer; extractedText?: string | null; linkGroupId?: string };

/** A mount index with one database store, one folder store and the given blobs. */
function seedMountDb(blobs: Array<Blob & { mountPointId: string }>) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, mountType TEXT);
    CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT, extractedText TEXT, linkGroupId TEXT, lastModified TEXT);
    CREATE TABLE doc_mount_blobs (id TEXT PRIMARY KEY, fileId TEXT, data BLOB);
    INSERT INTO doc_mount_points VALUES ('db', 'database'), ('fs', 'filesystem');
  `);
  for (const blob of blobs) {
    db.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      `link-${blob.id}`, `file-${blob.id}`, blob.mountPointId, blob.relativePath, blob.extractedText ?? null, blob.linkGroupId ?? null, '2025-03-04T05:06:07.000Z',
    );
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
    docMountBlobs: {
      // Loads every blob row of a store with its extracted text: never asked.
      listByMountPoint: jest.fn(async () => {
        throw new Error('listByMountPoint is not for this migration');
      }),
      readData: jest.fn(async (id: string) => byId.get(id) ?? null),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => ({ id, fileType: 'blob' })),
      setLinkTimestamps: jest.fn(async () => true),
    },
  };
}

/** The mount index and the repositories, both holding `blobs` in the database store. */
function seedStore(blobs: Blob[]) {
  const seeded = seedMountDb(blobs.map((b) => ({ ...b, mountPointId: 'db' })));
  (global as Record<string, unknown>).__testMountDb = seeded.db;
  (getRepositories as jest.Mock).mockReturnValue(reposWith(blobs));
  return seeded;
}

/** `storeMountFile` as it leaves the mount index: a document at the path, and no blob. */
function storesDocuments() {
  (storeMountFile as jest.Mock).mockImplementation(async ({ relativePath }: { relativePath: string }) => {
    const db = (global as Record<string, unknown>).__testMountDb as InstanceType<typeof Database>;
    db.prepare('DELETE FROM doc_mount_blobs WHERE fileId IN (SELECT fileId FROM doc_mount_file_links WHERE relativePath = ?)').run(relativePath);
    return { kind: 'document', relativePath, linkId: 'link-good' };
  });
}

const KEPT = '---\ntags:\n  - heraldry\nlinkedBy: Hester Vane\n---\n\nThe family crest';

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

  it('does not count a picture kept in an album, nor a hard link of one', async () => {
    const { db, close } = seedMountDb([
      { id: 'kept', mountPointId: 'db', relativePath: 'photos/crest.svg', data: SVG, extractedText: KEPT, linkGroupId: 'g' },
      { id: 'twin', mountPointId: 'db', relativePath: 'art/crest.svg', data: SVG, linkGroupId: 'g' },
    ]);
    (global as Record<string, unknown>).__testMountDb = db;
    await expect(migration.shouldRun()).resolves.toBe(false);
    close();
  });

  it('counts an SVG whose text is empty or white space', async () => {
    const { db, close } = seedMountDb([
      { id: 'b1', mountPointId: 'db', relativePath: 'art/logo.svg', data: SVG, extractedText: ' \n' },
    ]);
    (global as Record<string, unknown>).__testMountDb = db;
    await expect(migration.shouldRun()).resolves.toBe(true);
    close();
  });

  it('answers no, without throwing, when a column it reads is not there', async () => {
    const { db, close } = seedMountDb([{ id: 'b1', mountPointId: 'db', relativePath: 'art/logo.svg', data: SVG }]);
    db.exec('ALTER TABLE doc_mount_file_links DROP COLUMN extractedText');
    (global as Record<string, unknown>).__testMountDb = db;
    await expect(migration.shouldRun()).resolves.toBe(false);
    close();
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
    seedStore(blobs);
    storesDocuments();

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

  it.each([
    ['throws', () => Promise.reject(new Error('database is locked'))],
    ['updates nothing', () => Promise.resolve(false)],
  ])('stands, and says so, when putting the modified time back %s', async (_what, setLinkTimestamps) => {
    const blobs: Blob[] = [{ id: 'good', relativePath: 'art/logo.svg', data: SVG }];
    seedStore(blobs);
    storesDocuments();
    const repos = reposWith(blobs);
    repos.docMountFileLinks.setLinkTimestamps.mockImplementation(setLinkTimestamps);
    (getRepositories as jest.Mock).mockReturnValue(repos);

    const result = await migration.run();

    expect(repos.docMountFileLinks.setLinkTimestamps).toHaveBeenCalledWith('link-good', {
      lastModified: '2025-03-04T05:06:07.000Z',
    });
    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(result.message).toContain('1 converted without keeping the modified time');
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ linkId: 'link-good' }));
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('reports a failure, and so defers to the next boot, when a store refuses the write', async () => {
    seedStore([{ id: 'good', relativePath: 'logo.svg', data: SVG }]);
    (storeMountFile as jest.Mock).mockRejectedValue(new Error('The store is being converted'));

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(result.itemsAffected).toBe(0);
    expect(migration.resumable).toBe(true);
  });

  it('never writes over a picture kept in an album, nor a hard link of one', async () => {
    seedStore([
      { id: 'good', relativePath: 'art/logo.svg', data: SVG },
      { id: 'kept', relativePath: 'photos/crest.svg', data: SVG, extractedText: KEPT },
      { id: 'described', relativePath: 'art/harbour.svg', data: SVG, extractedText: 'A harbour at dusk', linkGroupId: 'g' },
      { id: 'twin', relativePath: 'maps/harbour.svg', data: SVG, linkGroupId: 'g' },
    ]);
    storesDocuments();

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect((storeMountFile as jest.Mock).mock.calls.map(([call]) => call.relativePath)).toEqual(['art/logo.svg']);
    expect(result.message).toContain('3 kept or described picture(s)');
  });

  it('converts nothing, and defers to the next boot, when it cannot tell which SVGs carry a record', async () => {
    (getRepositories as jest.Mock).mockReturnValue(reposWith([{ id: 'good', relativePath: 'logo.svg', data: SVG }]));

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(storeMountFile).not.toHaveBeenCalled();
  });

  it('lists the drawings itself, and reads the bytes only of those it may convert', async () => {
    const blobs: Blob[] = [
      { id: 'good', relativePath: 'art/logo.svg', data: SVG },
      { id: 'kept', relativePath: 'photos/crest.svg', data: SVG, extractedText: KEPT },
      { id: 'png', relativePath: 'art/photo.webp', data: Buffer.from('RIFF') },
      { id: 'big', relativePath: 'art/survey.svg', data: Buffer.from(`<svg>${' '.repeat(1024 * 1024)}</svg>`) },
    ];
    seedStore(blobs);
    storesDocuments();
    const repos = reposWith(blobs);
    (getRepositories as jest.Mock).mockReturnValue(repos);

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(result.message).toContain('left 1 as blobs');
    expect(repos.docMountBlobs.listByMountPoint).not.toHaveBeenCalled();
    expect(repos.docMountBlobs.readData.mock.calls).toEqual([['good']]);
  });

  // A repository answers "nothing" when a read fails.
  it('is not a success, and defers to the next boot, when an SVG\'s bytes could not be read', async () => {
    const blobs: Blob[] = [{ id: 'good', relativePath: 'art/logo.svg', data: SVG }];
    seedStore(blobs);
    const repos = reposWith(blobs);
    repos.docMountBlobs.readData.mockResolvedValue(null);
    (getRepositories as jest.Mock).mockReturnValue(repos);

    const result = await migration.run();

    expect(storeMountFile).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.message).toContain('left 0 as blobs');
    expect(result.error).toContain('1 SVG(s) not converted; the next boot tries again');
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});
