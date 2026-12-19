/**
 * normalize-embeddings-unit-vectors-v1, against a real SQLite database.
 *
 * The pass normalises raw Float32 vectors only. A quantized blob (every
 * embedding written since 4.8) is left alone, and the pass stands down once
 * `quantize-embeddings-v1` is recorded (#714). Reads are paged, and
 * `shouldRun` looks past the first rows of a table (#747).
 *
 * Guards: migrations/scripts/normalize-embeddings-unit-vectors.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  sqliteTableExists: jest.fn((table: string) => {
    const db = (global as Record<string, any>).__testMainDb;
    return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
  }),
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

jest.mock('../../../lib/paths', () => ({
  getMountIndexDatabasePath: jest.fn(() => '/nonexistent/quilltap-mount-index.db'),
}));

import {
  normalizeEmbeddingsUnitVectorsMigration as migration,
  decodeRawFloat32,
} from '../../../migrations/scripts/normalize-embeddings-unit-vectors';
import {
  float32ToBlob,
  float32ToBlobRaw,
  isQuantizedEmbeddingBlob,
} from '@/lib/embedding/float32-conversion';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function unitVector(dim: number, seed: number): number[] {
  const v = Array.from({ length: dim }, (_, i) => Math.sin(seed + i) + 0.1);
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
}

function norm(v: Float32Array): number {
  let sum = 0;
  for (const x of v) sum += x * x;
  return Math.sqrt(sum);
}

function insert(id: string, blob: Buffer | string): void {
  db.prepare('INSERT INTO memories (id, embedding) VALUES (?, ?)').run(id, blob);
}

function stored(id: string): Buffer {
  return (db.prepare('SELECT embedding FROM memories WHERE id = ?').get(id) as { embedding: Buffer }).embedding;
}

function recordInLedger(id: string): void {
  db.exec('CREATE TABLE IF NOT EXISTS "migrations_state" ("id" TEXT PRIMARY KEY)');
  db.prepare('INSERT INTO migrations_state (id) VALUES (?)').run(id);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "embedding" BLOB)');
});

afterEach(() => {
  db.close();
});

describe('normalize-embeddings-unit-vectors-v1', () => {
  it('is labelled with the release that first shipped it', () => {
    expect(migration.introducedInVersion).toBe('4.3.0');
  });

  it('leaves quantized embeddings alone when it was never recorded (#714)', async () => {
    const blobs = Array.from({ length: 5 }, (_, i) => float32ToBlob(unitVector(1536, i)));
    blobs.forEach((blob, i) => {
      expect(isQuantizedEmbeddingBlob(blob)).toBe(true);
      insert(`m${i}`, blob);
    });

    await expect(migration.shouldRun()).resolves.toBe(false);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    blobs.forEach((blob, i) => {
      expect(stored(`m${i}`).equals(blob)).toBe(true);
    });
  });

  it('normalises raw vectors and skips quantized ones in the same table', async () => {
    const quantized = float32ToBlob(unitVector(8, 1));
    const rawLong = float32ToBlobRaw([3, 4, 0, 0, 0, 0, 0, 0]);
    const rawUnit = float32ToBlobRaw(unitVector(8, 2));
    insert('quantized', quantized);
    insert('raw-long', rawLong);
    insert('raw-unit', rawUnit);
    insert('text', '[1,2,3]');
    insert('odd', Buffer.from([1, 2, 3]));

    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);

    const fixed = decodeRawFloat32(stored('raw-long'));
    expect(fixed).not.toBeNull();
    expect(norm(fixed!)).toBeCloseTo(1, 5);
    expect(fixed![0]).toBeCloseTo(0.6, 5);
    expect(stored('quantized').equals(quantized)).toBe(true);
    expect(stored('raw-unit').equals(rawUnit)).toBe(true);
    expect(stored('odd').equals(Buffer.from([1, 2, 3]))).toBe(true);

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('stands down once quantize-embeddings-v1 is recorded', async () => {
    insert('raw-long', float32ToBlobRaw([3, 4]));
    recordInLedger('quantize-embeddings-v1');

    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('finds an unnormalised vector beyond the first rows of a table (#747)', async () => {
    for (let i = 0; i < 1200; i++) insert(`unit-${i}`, float32ToBlobRaw(unitVector(4, i)));
    insert('late', float32ToBlobRaw([2, 0, 0, 0]));

    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();
    expect(result.itemsAffected).toBe(1);
    expect(norm(decodeRawFloat32(stored('late'))!)).toBeCloseTo(1, 5);
  });

  it('never reads a whole table in one statement (#747)', async () => {
    for (let i = 0; i < 3; i++) insert(`m${i}`, float32ToBlobRaw([2, 0]));
    const prepare = jest.spyOn(db, 'prepare');

    await migration.run();

    const embeddingReads = prepare.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => /SELECT[^;]*\bembedding\b[^;]*FROM/i.test(sql) && !/COUNT\(\*\)/i.test(sql));
    expect(embeddingReads.length).toBeGreaterThan(0);
    for (const sql of embeddingReads) expect(sql).toMatch(/LIMIT \d+/);
  });
});
