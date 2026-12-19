/**
 * The question a text-compression migration's `shouldRun` asks: does any row
 * still hold a large value that is not a compressed text blob?
 *
 * The passes walk their table in rowid order and commit a batch at a time, so
 * an interrupted pass leaves the low rowids converted and the rest not. A
 * gate that samples a few rows without an order reads exactly those low
 * rowids and answers "nothing to do" for good (#734). This one asks SQLite
 * whether an unconverted value exists anywhere, and stops at the first.
 *
 * Cheap on a converted table: `typeof()` reads a row's header, not its
 * payload, and a compressed value is a BLOB whose first two bytes are checked
 * without decoding it.
 *
 * @module migrations/lib/compressed-text-gate
 */

import {
  TEXT_BLOB_MAGIC,
  TEXT_BLOB_VERSION,
  TEXT_COMPRESSION_MIN_BYTES,
} from '@/lib/database/text-compression';

/** What a pass needs of a connection: better-sqlite3's `Database`, or anything shaped like it. */
interface GateDb {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}

const HEADER_HEX = [TEXT_BLOB_MAGIC, TEXT_BLOB_VERSION]
  .map((byte) => byte.toString(16).padStart(2, '0').toUpperCase())
  .join('');

/**
 * SQL that is true for a row whose `column` holds at least the compression
 * floor's worth of bytes and is not a compressed text blob: plain TEXT, or a
 * BLOB without the codec's header.
 */
export function uncompressedTextPredicate(column: string): string {
  const col = `"${column}"`;
  return (
    `(${col} IS NOT NULL AND (` +
    `(typeof(${col}) = 'text' AND length(CAST(${col} AS BLOB)) >= ${TEXT_COMPRESSION_MIN_BYTES})` +
    ` OR (typeof(${col}) = 'blob' AND length(${col}) >= ${TEXT_COMPRESSION_MIN_BYTES}` +
    ` AND hex(substr(${col}, 1, 2)) != '${HEADER_HEX}')` +
    `))`
  );
}

/** Whether any row of `table` still holds an uncompressed large value in one of `columns`. */
export function hasUncompressedText(db: GateDb, table: string, columns: readonly string[]): boolean {
  const where = columns.map(uncompressedTextPredicate).join(' OR ');
  return db.prepare(`SELECT 1 FROM "${table}" WHERE ${where} LIMIT 1`).get() !== undefined;
}
