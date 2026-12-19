/**
 * apply-embedding-profile-truncation-v1 (#733, #747), against a real database.
 *
 *   - only the default embedding profile's target counts;
 *   - a quantized blob is never sliced as raw Float32;
 *   - rows are read in pages;
 *   - a backup made the same day is reused, and a failure is deferred.
 *
 * Guards: migrations/scripts/apply-embedding-profile-truncation.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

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
  };
});

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => '/nonexistent/quilltap-mount-index.db'),
  getSQLiteDatabasePath: jest.fn(() => (global as Record<string, unknown>).__testMainDbPath as string),
}));

import { applyEmbeddingProfileTruncationMigration as migration } from '../../../migrations/scripts/apply-embedding-profile-truncation';
import { float32ToBlob, float32ToBlobRaw } from '@/lib/embedding/float32-conversion';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let tmpDir: string;
let db: any;

function addProfile(id: string, isDefault: boolean, truncateTo: number | null): void {
  db.prepare('INSERT INTO embedding_profiles (id, isDefault, truncateToDimensions, normalizeL2) VALUES (?, ?, ?, 1)').run(
    id, isDefault ? 1 : 0, truncateTo,
  );
}

function addMemory(id: string, blob: Buffer): void {
  db.prepare('INSERT INTO memories (id, embedding) VALUES (?, ?)').run(id, blob);
}

function dims(id: string): number {
  const blob = (db.prepare('SELECT embedding FROM memories WHERE id = ?').get(id) as { embedding: Buffer }).embedding;
  return blob.byteLength / 4;
}

function raw(dim: number, seed = 1): Buffer {
  return float32ToBlobRaw(Array.from({ length: dim }, (_, i) => Math.sin(seed + i) + 1.5));
}

function backups(): string[] {
  return fs.readdirSync(tmpDir).filter((name) => name.includes('.bak-pre-matryoshka-'));
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-truncation-migration-'));
  (global as Record<string, unknown>).__testMainDbPath = path.join(tmpDir, 'quilltap.db');
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`
    CREATE TABLE "embedding_profiles" (
      "id" TEXT PRIMARY KEY, "isDefault" INTEGER DEFAULT 0,
      "truncateToDimensions" INTEGER, "normalizeL2" INTEGER
    );
    CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "embedding" BLOB);
  `);
});

afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('apply-embedding-profile-truncation-v1', () => {
  it('is resumable and labelled with the release that first shipped it', () => {
    expect(migration.resumable).toBe(true);
    expect(migration.introducedInVersion).toBe('4.4.0');
  });

  it('leaves the corpus alone when only a non-default profile truncates (#733)', async () => {
    addProfile('default', true, null);
    addProfile('other', false, 4);
    addMemory('m1', raw(12));

    await expect(migration.shouldRun()).resolves.toBe(false);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(dims('m1')).toBe(12);
    expect(backups()).toEqual([]);
  });

  it('slices to the default profile\'s target, not a smaller one on another profile', async () => {
    addProfile('default', true, 6);
    addProfile('other', false, 2);
    addMemory('m12', raw(12));
    addMemory('m6', raw(6));
    addMemory('m9', raw(9)); // 1.5x the target: left for a re-embed

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(dims('m12')).toBe(6);
    expect(dims('m6')).toBe(6);
    expect(dims('m9')).toBe(9);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('never slices a quantized blob', async () => {
    addProfile('default', true, 2); // 8 bytes
    // 13 dimensions quantized is 24 bytes: a multiple of 8, and not raw Float32.
    const quantized = float32ToBlob(Array.from({ length: 13 }, (_, i) => (i + 1) / 20));
    expect(quantized.byteLength).toBe(24);
    addMemory('q', quantized);

    await migration.run();

    const stored = (db.prepare('SELECT embedding FROM memories WHERE id = ?').get('q') as { embedding: Buffer }).embedding;
    expect(stored.equals(quantized)).toBe(true);
  });

  it('reads embeddings in pages (#747)', async () => {
    addProfile('default', true, 2);
    for (let i = 0; i < 1203; i++) addMemory(`m${i}`, raw(4, i));
    const prepare = jest.spyOn(db, 'prepare');

    const result = await migration.run();

    expect(result.itemsAffected).toBe(1203);
    const embeddingReads = prepare.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => /SELECT[^;]*\bid, embedding\b/i.test(sql));
    expect(embeddingReads.length).toBeGreaterThan(0);
    for (const sql of embeddingReads) expect(sql).toMatch(/LIMIT \d+/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE length(embedding) != 8').get().n).toBe(0);
  });

  it('reuses the backup it made earlier the same day', async () => {
    addProfile('default', true, 2);
    addMemory('first', raw(4));
    await migration.run();
    expect(backups()).toHaveLength(1);

    addMemory('second', raw(4));
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(dims('second')).toBe(2);
    expect(backups()).toHaveLength(1);
  });

  it('fails without writing when the backup cannot be made', async () => {
    addProfile('default', true, 2);
    addMemory('m', raw(4));
    (global as Record<string, unknown>).__testMainDbPath = path.join(tmpDir, 'no-such-dir', 'quilltap.db');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(dims('m')).toBe(4);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});
