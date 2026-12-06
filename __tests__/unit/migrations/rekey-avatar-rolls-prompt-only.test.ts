/**
 * @jest-environment node
 *
 * rekey-avatar-rolls-prompt-only-v1 — gives every cached avatar the key of its
 * prompt alone, so rolls painted by different image profiles share one
 * configuration. Real SQLite, so the UPDATE is exercised.
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) => !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn((table: string, column: string) =>
      db().prepare(`PRAGMA table_info("${table}")`).all().some((c: { name: string }) => c.name === column),
    ),
  };
});

import { rekeyAvatarRollsPromptOnlyMigration as migration } from '../../../migrations/scripts/rekey-avatar-rolls-prompt-only-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify } from '@/lib/startup/prettify';
import { deriveAvatarCacheKey } from '@/lib/image-gen/avatar-cache';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const COAT = 'Solo portrait of a single woman: Friday. A long camel coat.';
const GOWN = 'Solo portrait of a single woman: Friday. A silver gown.';

let db: any;
const keyOf = (id: string) => db.prepare('SELECT generationKey AS k FROM files WHERE id = ?').get(id).k;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE "files" ("id" TEXT PRIMARY KEY, "generationKey" TEXT, "generationPrompt" TEXT, "generationModel" TEXT);`);
  const insert = db.prepare('INSERT INTO files VALUES (?,?,?,?)');
  // One prompt painted by two models: two old keys.
  insert.run('coat-a', 'old-key-profile-a', COAT, 'model-a');
  insert.run('coat-b', 'old-key-profile-b', COAT, 'model-b');
  insert.run('gown', 'old-key-gown', GOWN, 'model-a');
  // Not avatars, or not re-keyable.
  insert.run('backdrop', null, 'A rainy street', 'model-a');
  insert.run('promptless', 'old-key-promptless', null, 'model-a');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => db?.close());

describe('rekey-avatar-rolls-prompt-only-v1', () => {
  it('is registered and has a loading-screen label', () => {
    expect(migrations.map((m: { id: string }) => m.id)).toContain(migration.id);
    expect(prettify(migration.id)).not.toBe(migration.id);
  });

  it('keys every roll on its prompt, so one prompt is one configuration whatever painted it', async () => {
    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(3);

    expect(keyOf('coat-a')).toBe(deriveAvatarCacheKey(COAT));
    expect(keyOf('coat-b')).toBe(deriveAvatarCacheKey(COAT));
    expect(keyOf('gown')).toBe(deriveAvatarCacheKey(GOWN));
    expect(keyOf('gown')).not.toBe(keyOf('coat-a'));
  });

  it('leaves alone a picture with no key and a roll with no prompt', async () => {
    await migration.run();
    expect(keyOf('backdrop')).toBeNull();
    expect(keyOf('promptless')).toBe('old-key-promptless');
  });

  it('has nothing left to do afterwards', async () => {
    await migration.run();
    expect(await migration.shouldRun()).toBe(false);
  });
});
