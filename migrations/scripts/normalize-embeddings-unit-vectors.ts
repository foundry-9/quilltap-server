/**
 * Migration: Normalize Embeddings to Unit Vectors
 *
 * All vector embeddings stored in the app are now L2-normalised to unit
 * length so cosine similarity reduces to a single dot product. This
 * migration walks every embedding BLOB across the main DB (memories,
 * vector_entries, conversation_chunks, help_docs) and the mount index DB
 * (doc_mount_chunks), normalising each vector in place.
 *
 * Idempotent: re-normalising a unit vector is a no-op within float
 * tolerance; the migration skips vectors already within 1e-4 of unit
 * length.
 *
 * Only raw Float32 BLOBs are read. Since 4.8 embeddings are stored in the
 * quantized format (`lib/embedding/float32-conversion.ts`), which has a
 * header and one byte per dimension and is already unit length; decoding one
 * as raw Float32 and writing it back destroyed it (#714). A quantized blob is
 * skipped row by row, and once `quantize-embeddings-v1` is recorded this
 * migration has nothing left to do and stands down.
 *
 * Each table is read a page at a time by rowid (#747), so a large table is
 * never held in memory at once, and `shouldRun` walks the same pages rather
 * than judging a table by its first 100 rows.
 *
 * Migration ID: normalize-embeddings-unit-vectors-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
} from '../lib/database-utils';
import { isMigrationRecordedIn } from '../lib/ledger-read';
import Database, { Database as DatabaseType } from 'better-sqlite3';
import fs from 'fs';
import { getMountIndexDatabasePath } from '../../lib/paths';
import { applyJournalMode } from '@/lib/database/backends/sqlite/journal-mode';
import { isQuantizedEmbeddingBlob } from '@/lib/embedding/float32-conversion';

const MIGRATION_ID = 'normalize-embeddings-unit-vectors-v1';
const QUANTIZE_MIGRATION_ID = 'quantize-embeddings-v1';
const UNIT_TOLERANCE = 1e-4;
/** Rows read per page (keyset-paginated by rowid) and written per transaction. */
const PAGE_SIZE = 500;
const MAIN_DB_TABLES = ['memories', 'vector_entries', 'conversation_chunks', 'help_docs'];

/**
 * The stored value as a raw Float32 vector, or null when it is not one: a
 * legacy JSON-text embedding, an empty blob, a quantized blob, or a blob
 * whose length is not a whole number of floats.
 */
export function decodeRawFloat32(value: Buffer | string | null): Float32Array | null {
  if (!value || typeof value === 'string') return null;
  if (value.byteLength === 0 || value.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return null;
  if (isQuantizedEmbeddingBlob(value)) return null;
  const view = new Float32Array(
    value.buffer,
    value.byteOffset,
    value.byteLength / Float32Array.BYTES_PER_ELEMENT
  );
  return new Float32Array(view);
}

function float32ToBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

function normInPlace(v: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const n = Math.sqrt(sum);
  if (n === 0) return 0;
  const inv = 1 / n;
  for (let i = 0; i < v.length; i++) v[i] = v[i] * inv;
  return n;
}

function isNearUnit(v: Float32Array): boolean {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  return Math.abs(Math.sqrt(sum) - 1) < UNIT_TOLERANCE;
}

/**
 * Open the mount index DB directly using the same pepper as the main DB.
 * Returns null if the DB file doesn't exist (no mount chunks to normalise).
 */
function openMountIndexDb(): DatabaseType | null {
  const dbPath = getMountIndexDatabasePath();
  if (!fs.existsSync(dbPath)) {
    return null;
  }
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
    if (pepper) {
      const keyHex = Buffer.from(pepper, 'base64').toString('hex');
      db.pragma(`key = "x'${keyHex}'"`);
    }
    applyJournalMode(db);
    db.pragma('busy_timeout = 5000');
    return db;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

interface EmbeddingRow {
  rid: number;
  id: string;
  embedding: Buffer | string | null;
}

/** Calls `visit` with each page of a table's embeddings, in rowid order, until it answers false. */
function forEachEmbeddingPage(
  db: DatabaseType,
  table: string,
  visit: (rows: EmbeddingRow[]) => boolean,
): void {
  const page = db.prepare(
    `SELECT rowid AS rid, id, embedding FROM "${table}"
      WHERE rowid > ? AND embedding IS NOT NULL
      ORDER BY rowid LIMIT ${PAGE_SIZE}`
  );
  let cursor = -Number.MAX_SAFE_INTEGER;
  for (;;) {
    const rows = page.all(cursor) as EmbeddingRow[];
    if (rows.length === 0) return;
    cursor = rows[rows.length - 1].rid;
    if (!visit(rows)) return;
  }
}

function tableHasUnnormalisedEmbeddings(db: DatabaseType, table: string): boolean {
  let found = false;
  try {
    forEachEmbeddingPage(db, table, (rows) => {
      for (const row of rows) {
        const v = decodeRawFloat32(row.embedding);
        if (v && !isNearUnit(v)) {
          found = true;
          return false;
        }
      }
      return true;
    });
  } catch (error) {
    logger.warn('Could not read embeddings to check their length; treating the table as normalised', {
      context: MIGRATION_ID,
      table,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
  return found;
}

function normaliseTable(db: DatabaseType, table: string): number {
  const total = (db.prepare(
    `SELECT COUNT(*) AS n FROM "${table}" WHERE embedding IS NOT NULL`
  ).get() as { n: number }).n;
  const update = db.prepare(
    `UPDATE "${table}" SET embedding = ? WHERE id = ?`
  );
  const writeMany = db.transaction((items: { id: string; blob: Buffer }[]) => {
    for (const item of items) update.run(item.blob, item.id);
  });

  let affected = 0;
  let scanned = 0;
  forEachEmbeddingPage(db, table, (rows) => {
    const batch: { id: string; blob: Buffer }[] = [];
    for (const row of rows) {
      const v = decodeRawFloat32(row.embedding);
      if (!v || isNearUnit(v)) continue;
      normInPlace(v);
      batch.push({ id: row.id, blob: float32ToBlob(v) });
    }
    if (batch.length > 0) {
      writeMany(batch);
      affected += batch.length;
    }
    scanned += rows.length;
    reportProgress(scanned, total, table);
    return true;
  });

  return affected;
}

export const normalizeEmbeddingsUnitVectorsMigration: Migration = {
  id: 'normalize-embeddings-unit-vectors-v1',
  description: 'Normalise all stored embeddings to unit length for fast cosine similarity',
  // First shipped in 4.3.0. The label used to say 3.3.0, which let the
  // baseline settle this pass on databases that predate it.
  introducedInVersion: '4.3.0',
  dependsOn: ['fix-text-embeddings-after-update-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;

    const main = getSQLiteDatabase();
    // Quantized vectors are stored unit length, and quantization replaced
    // every raw one it covers, so there is nothing left for this pass.
    if (isMigrationRecordedIn(main, QUANTIZE_MIGRATION_ID)) {
      logger.debug('Embeddings are already quantized; nothing to normalise', {
        context: MIGRATION_ID,
      });
      return false;
    }
    for (const table of MAIN_DB_TABLES) {
      if (sqliteTableExists(table) && tableHasUnnormalisedEmbeddings(main, table)) {
        return true;
      }
    }

    const mount = openMountIndexDb();
    if (mount) {
      try {
        const stmt = mount.prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name='doc_mount_chunks'`
        ).get() as { name: string } | undefined;
        if (stmt && tableHasUnnormalisedEmbeddings(mount, 'doc_mount_chunks')) {
          return true;
        }
      } finally {
        try { mount.close(); } catch { /* ignore */ }
      }
    }

    return false;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    const counts: Record<string, number> = {};

    try {
      const main = getSQLiteDatabase();
      for (const table of MAIN_DB_TABLES) {
        if (!sqliteTableExists(table)) continue;
        const affected = normaliseTable(main, table);
        counts[table] = affected;
        if (affected > 0) {
          logger.info(`Normalised ${affected} embeddings in ${table}`, {
            context: 'normalize-embeddings-unit-vectors-v1',
            table,
            affected,
          });
        }
      }

      const mount = openMountIndexDb();
      if (mount) {
        try {
          const tableExists = mount.prepare(
            `SELECT name FROM sqlite_master WHERE type='table' AND name='doc_mount_chunks'`
          ).get();
          if (tableExists) {
            const affected = normaliseTable(mount, 'doc_mount_chunks');
            counts['doc_mount_chunks'] = affected;
            if (affected > 0) {
              logger.info(`Normalised ${affected} embeddings in doc_mount_chunks`, {
                context: 'normalize-embeddings-unit-vectors-v1',
                table: 'doc_mount_chunks',
                affected,
              });
            }
          }
        } finally {
          try { mount.close(); } catch { /* ignore */ }
        }
      }

      const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
      const perTable = Object.entries(counts)
        .filter(([, n]) => n > 0)
        .map(([t, n]) => `${t}: ${n}`)
        .join(', ') || 'nothing to normalise';

      return {
        id: 'normalize-embeddings-unit-vectors-v1',
        success: true,
        itemsAffected: total,
        message: `Normalised embeddings to unit vectors — ${perTable}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to normalise embeddings', {
        context: 'normalize-embeddings-unit-vectors-v1',
        error: message,
      });
      return {
        id: 'normalize-embeddings-unit-vectors-v1',
        success: false,
        error: message,
        itemsAffected: 0,
        message: `Normalisation failed: ${message}`,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
