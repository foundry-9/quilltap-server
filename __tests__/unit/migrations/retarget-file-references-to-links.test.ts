/**
 * `retarget-file-references-to-links-v1` (refactor 4.17 file identity spec
 * §5.4, Phase 4) against real SQLite: a main database and an encrypted
 * mount-index file, as the migration opens them.
 *
 * The fixture holds one of each kind of `files` row the spec names — a row
 * with a recorded link, a row whose link must be inferred, two rows with
 * identical bytes and name over two links, more rows than links, a
 * disk-keyed row, a row whose bytes are gone — and one reference in every
 * main-database holder of §5.2, plus a content id in `attachments`, a holder
 * value that is already a link id, malformed JSON, and prose that names a
 * retired id. A second run must change nothing.
 *
 * Guards:
 *   - migrations/scripts/retarget-file-references-to-links-v1.ts
 *   - lib/files/retarget-references.ts
 *   - lib/file-storage/legacy-row-link.ts (matchLegacyRowsToLinks)
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const main = () => (global as Record<string, unknown>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(main),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(main(), table)),
    tableExists: actual.tableExists,
    columnExists: actual.columnExists,
    openMountIndexDbIfPresent: actual.openMountIndexDbIfPresent,
  };
});

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
}));

// The jest moduleNameMapper replaces the bare name with a no-op mock; hand the
// migration the real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

import { retargetFileReferencesToLinksMigration as migration } from '../../../migrations/scripts/retarget-file-references-to-links-v1';
import { registerTextCodecFunction } from '../../../lib/database/backends/sqlite/text-codec-function';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const UPLOADS = 'mp-uploads';
const LANTERN = 'mp-lantern';

let tmpDir: string;
let mainDb: any;
let mountDb: any;

function makeMainDb() {
  const db = new Database(':memory:');
  registerTextCodecFunction(db);
  db.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "originalFilename" TEXT NOT NULL, "category" TEXT NOT NULL DEFAULT 'IMAGE',
      "storageKey" TEXT, "mountLinkId" TEXT, "linkedTo" TEXT DEFAULT '[]', "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "characters" (
      "id" TEXT PRIMARY KEY, "defaultImageId" TEXT, "avatarOverrides" TEXT DEFAULT '[]',
      "archiveFileId" TEXT, "archivedAvatarFileId" TEXT
    );
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "characterAvatars" TEXT, "storyBackgroundImageId" TEXT);
    CREATE TABLE "chat_avatar_timeline" ("id" TEXT PRIMARY KEY, "imageId" TEXT);
    CREATE TABLE "chat_messages" (
      "id" TEXT PRIMARY KEY, "content" TEXT, "attachments" TEXT DEFAULT '[]', "pendingExternalAttachments" TEXT
    );
    CREATE TABLE "chat_disguise_timeline" ("id" TEXT PRIMARY KEY, "snapshot" TEXT);
  `);
  return db;
}

/** Encrypted the way the migration opens it (ENCRYPTION_MASTER_PEPPER when set). */
function makeMountDb(file: string) {
  const db = new Database(file);
  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  db.exec(`
    CREATE TABLE "doc_mount_files" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL);
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
      "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL
    );
  `);
  return db;
}

const at = (minute: number): string => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

/** Content, its blob, and its links. */
function seedContent(contentId: string, links: Array<{ id: string; store?: string; path: string; original?: string; createdAt: string }>) {
  mountDb.prepare('INSERT INTO doc_mount_files (id) VALUES (?)').run(contentId);
  mountDb.prepare('INSERT INTO doc_mount_blobs (id, fileId) VALUES (?, ?)').run(`blob-${contentId}`, contentId);
  for (const link of links) {
    mountDb
      .prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(link.id, contentId, link.store ?? UPLOADS, link.path, path.posix.basename(link.path), link.original ?? path.posix.basename(link.path), link.createdAt);
  }
}

function seedRow(id: string, opts: { content?: string; key?: string; store?: string; name: string; createdAt: string; mountLinkId?: string | null; category?: string }) {
  const key = opts.key ?? `mount-blob:${opts.store ?? UPLOADS}:blob-${opts.content}`;
  mainDb
    .prepare('INSERT INTO files (id, originalFilename, category, storageKey, mountLinkId, createdAt) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, opts.name, opts.category ?? 'IMAGE', key, opts.mountLinkId ?? null, opts.createdAt);
}

/**
 * The fixture. Row → expected link:
 *   file-recorded → link-recorded (recorded)
 *   file-inferred → link-portrait (inferred; its `photos/` copy is passed over)
 *   file-twin-1 / file-twin-2 → link-twin-1 / link-twin-2 (one to one, nearest time)
 *   file-extra-1 / file-extra-2 → link-extra (one link for two rows: the second shares it)
 *   file-other-store → none (its content is linked only in another store)
 *   file-gone → none (blob gone); file-disk → none (disk-keyed, left for the boot step)
 */
function seedFixture() {
  seedContent('c-recorded', [{ id: 'link-recorded', path: 'chat/note.webp', createdAt: at(5) }]);
  seedRow('file-recorded', { content: 'c-recorded', name: 'something-else.webp', createdAt: at(0), mountLinkId: 'link-recorded' });

  seedContent('c-portrait', [
    { id: 'link-portrait-photo', path: 'photos/portrait.webp', createdAt: at(10) },
    { id: 'link-portrait', path: 'images/portrait.webp', createdAt: at(11) },
  ]);
  seedRow('file-inferred', { content: 'c-portrait', name: 'portrait.webp', createdAt: at(10) });

  seedContent('c-twin', [
    { id: 'link-twin-1', path: 'chat/twin.webp', createdAt: at(20) },
    { id: 'link-twin-2', path: 'chat/twin (1).webp', original: 'twin.webp', createdAt: at(30) },
  ]);
  seedRow('file-twin-2', { content: 'c-twin', name: 'twin.webp', createdAt: at(30) });
  seedRow('file-twin-1', { content: 'c-twin', name: 'twin.webp', createdAt: at(20) });

  seedContent('c-extra', [{ id: 'link-extra', path: 'chat/extra.webp', createdAt: at(40) }]);
  seedRow('file-extra-1', { content: 'c-extra', name: 'extra.webp', createdAt: at(40) });
  seedRow('file-extra-2', { content: 'c-extra', name: 'extra.webp', createdAt: at(45) });

  seedContent('c-elsewhere', [{ id: 'link-elsewhere', store: LANTERN, path: 'bg/elsewhere.webp', createdAt: at(50) }]);
  seedRow('file-other-store', { content: 'c-elsewhere', name: 'elsewhere.webp', createdAt: at(50) });

  seedRow('file-gone', { key: `mount-blob:${UPLOADS}:blob-missing`, name: 'gone.md', createdAt: at(60) });
  seedRow('file-disk', { key: 'file-disk/upload.png', name: 'upload.png', createdAt: at(61) });
  seedRow('file-archive', { key: 'file-archive/character-archive.qtap', name: 'a.qtap', createdAt: at(62), category: 'ARCHIVE' });

  // A content id some older chat attached: its oldest link wins.
  seedContent('c-attached', [
    { id: 'link-attached-new', path: 'chat/attached.pdf', createdAt: at(71) },
    { id: 'link-attached-old', store: LANTERN, path: 'chat/attached.pdf', createdAt: at(70) },
  ]);

  // ── references, one per holder ──────────────────────────────────────────
  mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run(
    'char-1',
    'file-inferred',
    JSON.stringify([
      { chatId: 'chat-1', imageId: 'file-twin-1' },
      { chatId: 'chat-2', imageId: 'link-recorded' },   // already a link id
      { chatId: 'chat-3', imageId: 'file-gone' },       // names nothing: left
    ]),
    'file-archive',
    'file-thumb',
  );
  mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run('char-2', 'link-portrait', '{not json', null, null);
  // Archived-avatar thumbnails: one nothing else names, one that is also a portrait.
  seedRow('file-thumb', { key: 'file-thumb/thumb.webp', name: 'thumb.webp', createdAt: at(63) });
  seedRow('file-thumb-shared', { key: 'file-thumb-shared/thumb.webp', name: 'thumb.webp', createdAt: at(64) });
  mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run('char-3', 'file-thumb-shared', '[]', null, 'file-thumb-shared');
  mainDb.prepare('INSERT INTO chats VALUES (?, ?, ?)').run(
    'chat-1',
    JSON.stringify({ 'char-1': { imageId: 'file-recorded', generatedAt: at(1), afterMessageCount: 4 }, 'char-2': { imageId: 'link-portrait' } }),
    'file-twin-2',
  );
  mainDb.prepare('INSERT INTO chats VALUES (?, ?, ?)').run('chat-2', 'not json either', 'file-disk');
  mainDb.prepare('INSERT INTO chat_avatar_timeline VALUES (?, ?)').run('tl-1', 'file-extra-1');
  mainDb.prepare('INSERT INTO chat_avatar_timeline VALUES (?, ?)').run('tl-2', 'file-extra-2');
  mainDb.prepare('INSERT INTO chat_avatar_timeline VALUES (?, ?)').run('tl-3', 'file-gone');
  mainDb.prepare('INSERT INTO chat_avatar_timeline VALUES (?, ?)').run('tl-4', null);
  mainDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run(
    'msg-1',
    'See /api/v1/files/file-recorded for the note.',
    JSON.stringify(['file-recorded', 'link-recorded', 'c-attached', 'file-disk', 'file-gone', 'file-other-store', 'unknown-id']),
    JSON.stringify([{ fileId: 'file-inferred', filename: 'portrait.webp', mimeType: 'image/webp', sizeBytes: 9, downloadUrl: '/api/v1/files/file-inferred' }]),
  );
  mainDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run('msg-2', 'hello', '[broken', null);
  mainDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run('msg-3', 'plain', '[]', null);
  mainDb.prepare('INSERT INTO chat_disguise_timeline VALUES (?, ?)').run(
    'dg-1',
    JSON.stringify({ disguiseId: 'disguise-1', name: 'The Courier', portraitImageId: 'file-twin-2' }),
  );
  mainDb.prepare('INSERT INTO chat_disguise_timeline VALUES (?, ?)').run('dg-2', null);
}

const aliases = (): Record<string, [string, string]> =>
  Object.fromEntries(
    (mountDb.prepare('SELECT legacyFileId, linkId, matchedBy FROM doc_mount_link_aliases').all() as Array<{ legacyFileId: string; linkId: string; matchedBy: string }>)
      .map(row => [row.legacyFileId, [row.linkId, row.matchedBy]]),
  );
const one = (sql: string, ...params: unknown[]) => mainDb.prepare(sql).get(...params);
const json = (sql: string, ...params: unknown[]) => JSON.parse(Object.values(one(sql, ...params) as object)[0] as string);

/** Every row of every table the migration may touch, in both databases. */
function snapshot() {
  const dump = (db: any, table: string) => db.prepare(`SELECT * FROM "${table}" ORDER BY 1`).all();
  return {
    main: ['files', 'characters', 'chats', 'chat_avatar_timeline', 'chat_messages', 'chat_disguise_timeline'].map(t => dump(mainDb, t)),
    mount: ['doc_mount_link_aliases', 'doc_mount_file_links'].map(t => dump(mountDb, t)),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retarget-refs-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  mainDb = makeMainDb();
  mountDb = makeMountDb(mountPath);
  (global as Record<string, unknown>).__testMainDb = mainDb;
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  seedFixture();
});

afterEach(() => {
  mainDb?.close();
  mountDb?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('retarget-file-references-to-links-v1', () => {
  it('should run until the files.mountLinkId index exists, and not after', async () => {
    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(one(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_files_mountLinkId'`)).toBeTruthy();
    expect(await migration.shouldRun()).toBe(false);
  });

  describe('step 1: aliases', () => {
    beforeEach(async () => {
      expect((await migration.run()).success).toBe(true);
    });

    it('records the row\'s own link, and infers the rest by store, content, name and time', () => {
      const a = aliases();
      expect(a['file-recorded']).toEqual(['link-recorded', 'recorded']);
      // The `photos/` copy is nearer in time but is used only when nothing else holds the bytes.
      expect(a['file-inferred']).toEqual(['link-portrait', 'inferred']);
    });

    it('gives two rows with identical bytes and name two links, each the one made nearest it', () => {
      const a = aliases();
      expect(a['file-twin-1']).toEqual(['link-twin-1', 'inferred']);
      expect(a['file-twin-2']).toEqual(['link-twin-2', 'inferred']);
    });

    it('gives a row left over when there are more rows than links the link its twin got', () => {
      const a = aliases();
      expect(a['file-extra-1']).toEqual(['link-extra', 'inferred']);
      expect(a['file-extra-2']).toEqual(['link-extra', 'inferred']);
    });

    it('gives no alias to a row with no bytes, no link in its store, or no mount-blob key', () => {
      const a = aliases();
      for (const id of ['file-gone', 'file-other-store', 'file-disk', 'file-archive']) expect(a[id]).toBeUndefined();
      expect(Object.keys(a)).toHaveLength(6);
    });

    it('never writes files.mountLinkId', () => {
      const rows = mainDb.prepare('SELECT id, mountLinkId FROM files ORDER BY id').all() as Array<{ id: string; mountLinkId: string | null }>;
      expect(rows.filter(r => r.mountLinkId).map(r => r.id)).toEqual(['file-recorded']);
    });
  });

  describe('step 2: every main-database holder', () => {
    beforeEach(async () => {
      expect((await migration.run()).success).toBe(true);
    });

    it('characters.defaultImageId', () => {
      expect(one('SELECT defaultImageId FROM characters WHERE id = ?', 'char-1')).toEqual({ defaultImageId: 'link-portrait' });
      // Already a link id: left exactly as it was.
      expect(one('SELECT defaultImageId FROM characters WHERE id = ?', 'char-2')).toEqual({ defaultImageId: 'link-portrait' });
    });

    it('characters.avatarOverrides[].imageId, leaving a link id and an id that names nothing', () => {
      expect(json('SELECT avatarOverrides FROM characters WHERE id = ?', 'char-1')).toEqual([
        { chatId: 'chat-1', imageId: 'link-twin-1' },
        { chatId: 'chat-2', imageId: 'link-recorded' },
        { chatId: 'chat-3', imageId: 'file-gone' },
      ]);
    });

    it('leaves malformed JSON exactly as it was and counts it', async () => {
      expect(one('SELECT avatarOverrides FROM characters WHERE id = ?', 'char-2')).toEqual({ avatarOverrides: '{not json' });
      expect(one('SELECT characterAvatars FROM chats WHERE id = ?', 'chat-2')).toEqual({ characterAvatars: 'not json either' });
      expect(one('SELECT attachments FROM chat_messages WHERE id = ?', 'msg-2')).toEqual({ attachments: '[broken' });
    });

    it('chats.characterAvatars{}.imageId', () => {
      expect(json('SELECT characterAvatars FROM chats WHERE id = ?', 'chat-1')).toEqual({
        'char-1': { imageId: 'link-recorded', generatedAt: at(1), afterMessageCount: 4 },
        'char-2': { imageId: 'link-portrait' },
      });
    });

    it('chats.storyBackgroundImageId, leaving a disk-keyed row\'s id for the boot step', () => {
      expect(one('SELECT storyBackgroundImageId FROM chats WHERE id = ?', 'chat-1')).toEqual({ storyBackgroundImageId: 'link-twin-2' });
      expect(one('SELECT storyBackgroundImageId FROM chats WHERE id = ?', 'chat-2')).toEqual({ storyBackgroundImageId: 'file-disk' });
    });

    it('chat_avatar_timeline.imageId', () => {
      const rows = mainDb.prepare('SELECT id, imageId FROM chat_avatar_timeline ORDER BY id').all();
      expect(rows).toEqual([
        { id: 'tl-1', imageId: 'link-extra' },
        { id: 'tl-2', imageId: 'link-extra' },
        { id: 'tl-3', imageId: 'file-gone' },
        { id: 'tl-4', imageId: null },
      ]);
    });

    it('chat_messages.attachments[], with a content id becoming its oldest link', () => {
      expect(json('SELECT attachments FROM chat_messages WHERE id = ?', 'msg-1')).toEqual([
        'link-recorded', 'link-recorded', 'link-attached-old', 'file-disk', 'file-gone', 'file-other-store', 'unknown-id',
      ]);
      expect(one('SELECT attachments FROM chat_messages WHERE id = ?', 'msg-3')).toEqual({ attachments: '[]' });
    });

    it('chat_messages.pendingExternalAttachments[], downloadUrl rebuilt with it', () => {
      expect(json('SELECT pendingExternalAttachments FROM chat_messages WHERE id = ?', 'msg-1')).toEqual([
        { fileId: 'link-portrait', filename: 'portrait.webp', mimeType: 'image/webp', sizeBytes: 9, downloadUrl: '/api/v1/files/link-portrait' },
      ]);
    });

    it('chat_disguise_timeline snapshot portraitImageId', () => {
      expect(json('SELECT snapshot FROM chat_disguise_timeline WHERE id = ?', 'dg-1')).toEqual({
        disguiseId: 'disguise-1', name: 'The Courier', portraitImageId: 'link-twin-2',
      });
      expect(one('SELECT snapshot FROM chat_disguise_timeline WHERE id = ?', 'dg-2')).toEqual({ snapshot: null });
    });

    it('nulls archivedAvatarFileId and leaves archiveFileId and message prose alone', () => {
      expect(one('SELECT archiveFileId, archivedAvatarFileId FROM characters WHERE id = ?', 'char-1'))
        .toEqual({ archiveFileId: 'file-archive', archivedAvatarFileId: null });
      expect(one('SELECT archivedAvatarFileId FROM characters WHERE id = ?', 'char-3')).toEqual({ archivedAvatarFileId: null });
      expect(one('SELECT content FROM chat_messages WHERE id = ?', 'msg-1'))
        .toEqual({ content: 'See /api/v1/files/file-recorded for the note.' });
    });
  });

  it('deletes an archived-avatar thumbnail\'s files row nothing else names, and keeps one a portrait still names', async () => {
    await migration.run();
    expect(one('SELECT id FROM files WHERE id = ?', 'file-thumb')).toBeUndefined();
    expect(one('SELECT id FROM files WHERE id = ?', 'file-thumb-shared')).toEqual({ id: 'file-thumb-shared' });
    expect(one('SELECT defaultImageId FROM characters WHERE id = ?', 'char-3')).toEqual({ defaultImageId: 'file-thumb-shared' });
    // The archive bundle is another column's, and stays.
    expect(one('SELECT id FROM files WHERE id = ?', 'file-archive')).toEqual({ id: 'file-archive' });
  });

  it('keeps a store-held archived thumbnail another character names as its portrait (#756)', async () => {
    // Row X is one character's archived thumbnail and another's portrait, and
    // lives in a store: the rewrite turns the portrait's id into X's link id.
    seedContent('c-held-thumb', [{ id: 'link-held-thumb', path: 'images/held-thumb.webp', createdAt: at(70) }]);
    seedRow('file-held-thumb', { content: 'c-held-thumb', name: 'held-thumb.webp', createdAt: at(70), mountLinkId: 'link-held-thumb' });
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run('char-archived', null, '[]', null, 'file-held-thumb');
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run('char-portrait', 'file-held-thumb', '[]', null, null);

    await migration.run();

    expect(one('SELECT defaultImageId FROM characters WHERE id = ?', 'char-portrait')).toEqual({ defaultImageId: 'link-held-thumb' });
    expect(one('SELECT archivedAvatarFileId FROM characters WHERE id = ?', 'char-archived')).toEqual({ archivedAvatarFileId: null });
    // The row survives, so the later copy passes can carry its facts to the link.
    expect(one('SELECT id FROM files WHERE id = ?', 'file-held-thumb')).toEqual({ id: 'file-held-thumb' });
  });

  it('keeps that thumbnail when a pass cut off after the characters holder is resumed', async () => {
    seedContent('c-held-thumb', [{ id: 'link-held-thumb', path: 'images/held-thumb.webp', createdAt: at(70) }]);
    seedRow('file-held-thumb', { content: 'c-held-thumb', name: 'held-thumb.webp', createdAt: at(70), mountLinkId: 'link-held-thumb' });
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run('char-archived', null, '[]', null, 'file-held-thumb');
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?)').run('char-portrait', 'file-held-thumb', '[]', null, null);
    // Cut the first pass off in a later holder's transaction (a full disk, a quit).
    mainDb.exec(`CREATE TRIGGER cut_off BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'cut off'); END;`);

    expect((await migration.run()).success).toBe(false);
    // The characters holder had committed; the thumbnail column had not been retired.
    expect(one('SELECT defaultImageId FROM characters WHERE id = ?', 'char-portrait')).toEqual({ defaultImageId: 'link-held-thumb' });
    expect(one('SELECT archivedAvatarFileId FROM characters WHERE id = ?', 'char-archived')).toEqual({ archivedAvatarFileId: 'file-held-thumb' });
    expect(await migration.shouldRun()).toBe(true);

    mainDb.exec('DROP TRIGGER cut_off');
    expect((await migration.run()).success).toBe(true);

    expect(one('SELECT archivedAvatarFileId FROM characters WHERE id = ?', 'char-archived')).toEqual({ archivedAvatarFileId: null });
    expect(one('SELECT id FROM files WHERE id = ?', 'file-held-thumb')).toEqual({ id: 'file-held-thumb' });
  });

  describe('more matching cases', () => {
    beforeEach(() => {
      // A recorded link that now holds other bytes: the row falls to inference.
      seedContent('c-other', [{ id: 'link-other-content', path: 'chat/other.webp', createdAt: at(80) }]);
      seedContent('c-wrongrec', [{ id: 'link-wrongrec', path: 'chat/w.webp', createdAt: at(81) }]);
      seedRow('file-wrongrec', { content: 'c-wrongrec', name: 'w.webp', createdAt: at(81), mountLinkId: 'link-other-content' });
      // A recorded row holds the only link outside photos/; its twin shares it
      // rather than take the album copy (photos/ only when nothing else holds the bytes).
      seedContent('c-claim', [
        { id: 'link-claim-plain', path: 'chat/c.webp', createdAt: at(82) },
        { id: 'link-claim-photo', path: 'photos/c.webp', createdAt: at(83) },
      ]);
      seedRow('file-claim-recorded', { content: 'c-claim', name: 'c.webp', createdAt: at(82), mountLinkId: 'link-claim-plain' });
      seedRow('file-claim-twin', { content: 'c-claim', name: 'c.webp', createdAt: at(83) });
      // Only an album copy holds these bytes: it is used.
      seedContent('c-photo', [{ id: 'link-photo-only', path: 'photos/p.webp', createdAt: at(84) }]);
      seedRow('file-photo', { content: 'c-photo', name: 'p.webp', createdAt: at(84) });
    });

    it('a recorded link that holds other bytes falls to inference', async () => {
      await migration.run();
      expect(aliases()['file-wrongrec']).toEqual(['link-wrongrec', 'inferred']);
    });

    it('a twin of a recorded row shares the recorded link rather than take the album copy', async () => {
      await migration.run();
      const a = aliases();
      expect(a['file-claim-recorded']).toEqual(['link-claim-plain', 'recorded']);
      expect(a['file-claim-twin']).toEqual(['link-claim-plain', 'inferred']);
    });

    it('a photos-only pool is used', async () => {
      await migration.run();
      expect(aliases()['file-photo']).toEqual(['link-photo-only', 'inferred']);
    });
  });

  it('is resumable: a failed pass does not stop the boot, and is asked again', () => {
    expect(migration.resumable).toBe(true);
  });

  it('reports what it did, the unparseable values included', async () => {
    const result = await migration.run();
    expect(result.message).toContain('Recorded 6 alias(es) (1 recorded, 5 inferred, 1 sharing a link; 1 with no bytes, 1 with no link)');
    expect(result.message).toContain('left 3 unparseable value(s)');
    expect(result.message).toContain('cleared 2 archived-avatar id(s) (1 thumbnail row(s) deleted, 1 kept because something else names them)');
  });

  it('a second run changes nothing', async () => {
    await migration.run();
    const before = snapshot();
    const second = await migration.run();
    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
    expect(snapshot()).toEqual(before);
  });

  it('a run cut off after step 1 keeps the aliases it wrote and matches the rest around them', async () => {
    // A first pass that recorded one twin's alias the other way round, then stopped.
    mountDb.exec(`CREATE TABLE doc_mount_link_aliases (legacyFileId TEXT PRIMARY KEY, linkId TEXT NOT NULL, matchedBy TEXT NOT NULL, createdAt TEXT NOT NULL)`);
    mountDb.prepare(`INSERT INTO doc_mount_link_aliases VALUES ('file-twin-1', 'link-twin-2', 'inferred', ?)`).run(at(99));
    expect(await migration.shouldRun()).toBe(true);

    const result = await migration.run();

    expect(result.success).toBe(true);
    const a = aliases();
    expect(a['file-twin-1']).toEqual(['link-twin-2', 'inferred']);
    // link-twin-2 is taken, so the other twin gets the link that is left.
    expect(a['file-twin-2']).toEqual(['link-twin-1', 'inferred']);
    // And the references follow the aliases as recorded.
    expect(json('SELECT avatarOverrides FROM characters WHERE id = ?', 'char-1')[0]).toEqual({ chatId: 'chat-1', imageId: 'link-twin-2' });
  });

  it('runs without a mount index: no aliases, and only the archived-avatar ids change', async () => {
    mountDb.close();
    fs.rmSync((global as Record<string, unknown>).__testMountIndexPath as string);
    mountDb = null;

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(one('SELECT defaultImageId FROM characters WHERE id = ?', 'char-1')).toEqual({ defaultImageId: 'file-inferred' });
    expect(one('SELECT archivedAvatarFileId FROM characters WHERE id = ?', 'char-1')).toEqual({ archivedAvatarFileId: null });
    expect(await migration.shouldRun()).toBe(false);
  });
});
