/**
 * migrate-character-photos-to-vault-v1, against real SQLite databases.
 *
 * The pass mirrors character-tagged images into the character's vault. What
 * it must not do:
 *
 *   - delete an image row it never mirrored (a story background, an untagged
 *     upload), or strip a tag whose image did not reach a vault (#716);
 *   - read an avatar pointer that already names a store link as a broken
 *     `files.id` and null it, on a late run or a re-run (#717).
 *
 * Guards: migrations/scripts/migrate-character-photos-to-vault.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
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
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn(
      (table: string) =>
        !!mainDb().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table),
    ),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMountIndexPath as string),
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));

// The jest moduleNameMapper replaces the bare name with a no-op mock; hand the
// migration the real binding by absolute path.
jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);

import { migrateCharacterPhotosToVaultMigration as migration } from '../../../migrations/scripts/migrate-character-photos-to-vault';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const VAULT = 'vault-1';
const GHOST_VAULT = 'vault-gone';
const CHARACTER = 'char-1';
const GHOST_CHARACTER = 'char-2';
const CHAT = 'chat-1';

let tmpDir: string;
let mainDb: any;
let mountDb: any;
let savedPepper: string | undefined;

function seedSchemas(): void {
  mainDb.exec(`
    CREATE TABLE "characters" (
      "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL,
      "characterDocumentMountPointId" TEXT, "defaultImageId" TEXT,
      "avatarOverrides" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "sha256" TEXT NOT NULL, "originalFilename" TEXT, "mimeType" TEXT,
      "size" INTEGER, "category" TEXT, "source" TEXT, "description" TEXT,
      "generationPrompt" TEXT, "generationModel" TEXT, "generationRevisedPrompt" TEXT,
      "storageKey" TEXT, "tags" TEXT DEFAULT '[]', "linkedTo" TEXT DEFAULT '[]',
      "createdAt" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "chats" (
      "id" TEXT PRIMARY KEY, "characterAvatars" TEXT, "storyBackgroundImageId" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "chat_messages" ("id" TEXT PRIMARY KEY, "attachments" TEXT);
  `);
  mountDb.exec(`
    CREATE TABLE "doc_mount_points" (
      "id" TEXT PRIMARY KEY, "fileCount" INTEGER DEFAULT 0, "totalSizeBytes" INTEGER DEFAULT 0, "updatedAt" TEXT
    );
    CREATE TABLE "doc_mount_folders" (
      "id" TEXT PRIMARY KEY, "mountPointId" TEXT, "parentId" TEXT, "name" TEXT, "path" TEXT,
      "createdAt" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "doc_mount_files" (
      "id" TEXT PRIMARY KEY, "sha256" TEXT, "fileSizeBytes" INTEGER, "fileType" TEXT, "source" TEXT,
      "createdAt" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "doc_mount_blobs" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT, "sha256" TEXT, "sizeBytes" INTEGER, "storedMimeType" TEXT,
      "data" BLOB, "createdAt" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT, "mountPointId" TEXT REFERENCES "doc_mount_points"("id"),
      "relativePath" TEXT, "fileName" TEXT, "folderId" TEXT,
      "originalFileName" TEXT, "originalMimeType" TEXT, "description" TEXT, "descriptionUpdatedAt" TEXT,
      "conversionStatus" TEXT, "conversionError" TEXT, "plainTextLength" INTEGER,
      "extractedText" TEXT, "extractedTextSha256" TEXT, "extractionStatus" TEXT, "extractionError" TEXT,
      "chunkCount" INTEGER, "lastModified" TEXT, "createdAt" TEXT, "updatedAt" TEXT
    );
    CREATE TABLE "doc_mount_chunks" (
      "id" TEXT PRIMARY KEY, "linkId" TEXT, "mountPointId" TEXT, "chunkIndex" INTEGER, "content" TEXT,
      "tokenCount" INTEGER, "headingContext" TEXT, "embedding" BLOB, "createdAt" TEXT, "updatedAt" TEXT
    );
  `);
  mountDb.prepare('INSERT INTO doc_mount_points (id) VALUES (?)').run(VAULT);
}

function addCharacter(id: string, vaultId: string | null, extra: Record<string, unknown> = {}): void {
  mainDb
    .prepare(
      'INSERT INTO characters (id, name, characterDocumentMountPointId, defaultImageId, avatarOverrides) VALUES (?, ?, ?, ?, ?)',
    )
    .run(id, `Name of ${id}`, vaultId, extra.defaultImageId ?? null, extra.avatarOverrides ?? null);
}

/** A `files` row whose bytes are on disk under the files directory. */
function addImage(id: string, opts: { tags?: string[]; linkedTo?: string[]; bytes?: boolean } = {}): void {
  const key = `_general/${id}.webp`;
  if (opts.bytes !== false) {
    const abs = path.join(tmpDir, 'files', '_general');
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, `${id}.webp`), Buffer.from(`bytes of ${id}`));
  }
  mainDb
    .prepare(
      `INSERT INTO files (id, sha256, originalFilename, mimeType, size, category, source, storageKey, tags, linkedTo, createdAt)
       VALUES (?, ?, ?, 'image/webp', 10, 'IMAGE', 'GENERATED', ?, ?, ?, '2026-03-01T00:00:00.000Z')`,
    )
    .run(id, `sha-${id}`, `${id}.webp`, key, JSON.stringify(opts.tags ?? []), JSON.stringify(opts.linkedTo ?? []));
}

function fileRow(id: string): { tags: string } | undefined {
  return mainDb.prepare('SELECT tags FROM files WHERE id = ?').get(id);
}

function addVaultLink(linkId: string, relativePath: string): void {
  mountDb.prepare(`INSERT INTO doc_mount_files (id, sha256) VALUES (?, ?)`).run(`content-${linkId}`, `sha-of-${linkId}`);
  mountDb
    .prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath) VALUES (?, ?, ?, ?)')
    .run(linkId, `content-${linkId}`, VAULT, relativePath);
}

beforeEach(() => {
  // The migration keys the mount index with the pepper; these fixtures are plain.
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-photos-migration-'));
  const mountPath = path.join(tmpDir, 'quilltap-mount-index.db');
  (global as Record<string, unknown>).__testMountIndexPath = mountPath;
  (global as Record<string, unknown>).__testFilesDir = path.join(tmpDir, 'files');
  mainDb = new Database(':memory:');
  mountDb = new Database(mountPath);
  (global as Record<string, unknown>).__testMainDb = mainDb;
  seedSchemas();
});

afterEach(() => {
  if (savedPepper !== undefined) process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  mainDb.close();
  mountDb.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('migrate-character-photos-to-vault-v1', () => {
  it('mirrors a tagged image, strips its tag and collects the row', async () => {
    addCharacter(CHARACTER, VAULT);
    addImage('tagged', { tags: [CHARACTER] });

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    const links = mountDb.prepare('SELECT relativePath FROM doc_mount_file_links WHERE mountPointId = ?').all(VAULT);
    expect(links).toHaveLength(1);
    expect(String(links[0].relativePath)).toMatch(/^photos\//);
    expect(fileRow('tagged')).toBeUndefined();
  });

  it('keeps an untagged story background and an untagged upload (#716)', async () => {
    addCharacter(CHARACTER, VAULT);
    addImage('tagged', { tags: [CHARACTER] });
    addImage('background', { linkedTo: [CHAT] });
    addImage('upload');
    mainDb.prepare('INSERT INTO chats (id, storyBackgroundImageId) VALUES (?, ?)').run(CHAT, 'background');

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(fileRow('background')).toBeDefined();
    expect(fileRow('upload')).toBeDefined();
    expect(mainDb.prepare('SELECT storyBackgroundImageId AS id FROM chats WHERE id = ?').get(CHAT).id).toBe('background');
  });

  it('keeps a mirrored image that is also a chat\'s story background (#716)', async () => {
    addCharacter(CHARACTER, VAULT);
    addImage('both', { tags: [CHARACTER] });
    mainDb.prepare('INSERT INTO chats (id, storyBackgroundImageId) VALUES (?, ?)').run(CHAT, 'both');

    await migration.run();

    expect(fileRow('both')).toBeDefined();
    expect(JSON.parse(fileRow('both')!.tags)).toEqual([]);
  });

  it('keeps the tag and the row when the image did not reach a vault (#716)', async () => {
    addCharacter(CHARACTER, VAULT);
    addCharacter(GHOST_CHARACTER, GHOST_VAULT);
    addImage('tagged', { tags: [CHARACTER] });
    addImage('no-bytes', { tags: [CHARACTER], bytes: false });
    addImage('ghost-vault', { tags: [GHOST_CHARACTER] });

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(JSON.parse(fileRow('no-bytes')!.tags)).toEqual([CHARACTER]);
    expect(JSON.parse(fileRow('ghost-vault')!.tags)).toEqual([GHOST_CHARACTER]);
    expect(fileRow('tagged')).toBeUndefined();
  });

  it('leaves avatar pointers that already name store links (#717)', async () => {
    addVaultLink('link-default', 'images/avatar.webp');
    addVaultLink('link-override', 'photos/override.webp');
    addVaultLink('link-chat', 'photos/chat.webp');
    const overrides = JSON.stringify([{ chatId: CHAT, imageId: 'link-override' }]);
    addCharacter(CHARACTER, VAULT, { defaultImageId: 'link-default', avatarOverrides: overrides });
    addImage('tagged', { tags: [CHARACTER] });
    const avatars = JSON.stringify({ [CHARACTER]: { imageId: 'link-chat', generatedAt: 'x', afterMessageCount: 3 } });
    mainDb.prepare('INSERT INTO chats (id, characterAvatars) VALUES (?, ?)').run(CHAT, avatars);

    const result = await migration.run();

    expect(result.success).toBe(true);
    const character = mainDb.prepare('SELECT defaultImageId, avatarOverrides FROM characters WHERE id = ?').get(CHARACTER);
    expect(character.defaultImageId).toBe('link-default');
    expect(JSON.parse(character.avatarOverrides)).toEqual([{ chatId: CHAT, imageId: 'link-override' }]);
    const chat = mainDb.prepare('SELECT characterAvatars FROM chats WHERE id = ?').get(CHAT);
    expect(JSON.parse(chat.characterAvatars)[CHARACTER].imageId).toBe('link-chat');
  });

  it('still nulls a pointer that names neither a files row nor a link', async () => {
    addCharacter(CHARACTER, VAULT, { defaultImageId: 'nothing-anywhere' });
    addImage('tagged', { tags: [CHARACTER] });

    await migration.run();

    const character = mainDb.prepare('SELECT defaultImageId FROM characters WHERE id = ?').get(CHARACTER);
    expect(character.defaultImageId).toBeNull();
  });

  it('is harmless on a second run', async () => {
    addCharacter(CHARACTER, VAULT, { defaultImageId: 'tagged' });
    addImage('tagged', { tags: [CHARACTER] });
    addImage('background', { linkedTo: [CHAT] });

    await migration.run();
    const afterFirst = mainDb.prepare('SELECT defaultImageId FROM characters WHERE id = ?').get(CHARACTER).defaultImageId;
    expect(afterFirst).toBeTruthy();
    expect(afterFirst).not.toBe('tagged');

    // A re-run after an interruption: another tagged image makes it eligible again.
    addImage('later', { tags: [CHARACTER] });
    await migration.run();

    expect(mainDb.prepare('SELECT defaultImageId FROM characters WHERE id = ?').get(CHARACTER).defaultImageId).toBe(afterFirst);
    expect(fileRow('background')).toBeDefined();
  });
});
