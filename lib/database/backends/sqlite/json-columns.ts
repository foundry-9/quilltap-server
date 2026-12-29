/**
 * SQLite JSON Column Utilities
 *
 * Provides helpers for working with JSON data in SQLite columns,
 * including serialization, querying, and array operations.
 */

import { logger } from '@/lib/logger';

// ============================================================================
// JSON Serialization
// ============================================================================

/**
 * Serialize a value to JSON for storage in SQLite
 * Handles special cases like arrays and nested objects
 */
export function toJson(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  try {
    return JSON.stringify(value);
  } catch (error) {
    logger.error('Failed to serialize value to JSON', {
      error: getErrorMessage(error),
    });
    throw error;
  }
}

// ============================================================================
// JSON Field Detection
// ============================================================================

/**
 * Determine if a field should be stored as JSON based on its type
 */
function shouldStoreAsJson(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }

  // Arrays should always be JSON
  if (Array.isArray(value)) {
    return true;
  }

  // Objects (but not Date) should be JSON
  if (typeof value === 'object' && !(value instanceof Date)) {
    return true;
  }

  return false;
}

/**
 * Prepare a value for SQLite storage
 * Converts arrays and objects to JSON strings
 */
function prepareForStorage(value: unknown): string | number | Buffer | null {
  if (value === undefined || value === null) {
    return null;
  }

  // Buffer pass-through (for BLOB columns)
  if (Buffer.isBuffer(value)) {
    return value;
  }

  // Boolean to integer
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }

  // Date to ISO string
  if (value instanceof Date) {
    return value.toISOString();
  }

  // Array or object to JSON
  if (shouldStoreAsJson(value)) {
    return toJson(value);
  }

  // Strings and numbers pass through
  if (typeof value === 'string' || typeof value === 'number') {
    return value;
  }

  // Fallback to JSON
  return toJson(value);
}

// ============================================================================
// SQL Generation for JSON Queries
// ============================================================================

/** A JSON column's text: an empty text is read as nothing there, where the JSON functions would fail. */
const jsonTextOf = (column: string): string => `NULLIF("${column}", '')`;

/**
 * Generate SQL for extracting a JSON value
 * @param column The column name containing JSON
 * @param path The JSON path (e.g., '$.name' or '$.address.city')
 */
export function jsonExtract(column: string, path: string): string {
  return `json_extract(${jsonTextOf(column)}, '${path}')`;
}

/**
 * Generate SQL for checking if any element in a JSON array matches a LIKE pattern
 * Used for regex-like text search on array fields like keywords
 * @param column The column name containing a JSON array
 * @param pattern The LIKE pattern to match (use % for wildcards)
 * @param options.escaped The pattern escapes `%`/`_` with `\` (declares ESCAPE)
 */
export function jsonArrayContainsLike(
  column: string,
  pattern: string,
  options: { escaped?: boolean } = {}
): { sql: string; params: unknown[] } {
  // An escaped pattern (built by escapeLikeLiteral) must declare its escape
  // character, or the backslashes are matched literally.
  const escape = options.escaped ? ` ESCAPE '\\'` : '';
  return {
    sql: `EXISTS (SELECT 1 FROM json_each(${jsonTextOf(column)}) WHERE value LIKE ?${escape})`,
    params: [pattern],
  };
}

// ============================================================================
// BLOB Serialization (Float32 embeddings)
// ============================================================================
// Implementations live in lib/embedding/float32-conversion.ts and are
// re-exported here so existing SQLite-backend imports keep working.

import { embeddingToBlob, blobToEmbedding, hasQuantizedEmbeddingHeader, isQuantizedEmbeddingBlob, parseLegacyEmbeddingText } from '@/lib/embedding/float32-conversion';
import { textToBlob } from '@/lib/database/text-compression';
import { getErrorMessage } from '@/lib/error-utils';
export { embeddingToBlob, blobToEmbedding, hasQuantizedEmbeddingHeader, isQuantizedEmbeddingBlob, parseLegacyEmbeddingText };

// ============================================================================
// Type Conversion Helpers
// ============================================================================

/**
 * Convert a document for SQLite storage, for a caller that writes its own
 * INSERT. A list or an object is stored as JSON because of its value; the
 * collection and the table layer go by the column (`lib/database/table-codec.ts`).
 */
export function documentToRow(
  document: Record<string, unknown>,
  jsonColumns: string[] = [],
  blobColumns: Set<string> = new Set(),
  compressedColumns: Set<string> = new Set()
): Record<string, string | number | Buffer | null> {
  const row: Record<string, string | number | Buffer | null> = {};

  for (const [key, value] of Object.entries(document)) {
    // Compressed text columns are checked FIRST: the value may also be a JSON
    // column (llm_logs.request is both), in which case it is serialized to
    // JSON and then handed to the codec. Encoding last, after the JSON branch
    // had already written a string, would mean every new branch has to
    // remember the codec exists.
    if (compressedColumns.has(key)) {
      if (value === null || value === undefined) {
        row[key] = null;
      } else {
        const text = typeof value === 'string' ? value : toJson(value);
        row[key] = typeof text === 'string' ? (textToBlob(text) as string | Buffer) : text;
      }
      continue;
    }

    // BLOB columns: convert Float32Array or number[] to Float32 Buffer
    if (blobColumns.has(key) && value instanceof Float32Array) {
      row[key] = value.length === 0 ? null : embeddingToBlob(value);
    } else if (blobColumns.has(key) && Array.isArray(value) && typeof value[0] === 'number') {
      row[key] = embeddingToBlob(value as number[]);
    } else if (blobColumns.has(key) && Array.isArray(value) && value.length === 0) {
      row[key] = null; // Empty embedding arrays stored as NULL
    } else if (blobColumns.has(key) && Buffer.isBuffer(value)) {
      row[key] = value;
    } else if (jsonColumns.includes(key) || (shouldStoreAsJson(value) && !blobColumns.has(key))) {
      // Detect embedding arrays being accidentally stored as JSON text
      if (key === 'embedding' && Array.isArray(value) && value.length > 100 && typeof value[0] === 'number') {
        logger.warn('Embedding array being stored as JSON text instead of BLOB — its table does not declare the column as a blob', {
          context: 'documentToRow',
          column: key,
          dimensions: value.length,
          blobColumnsList: Array.from(blobColumns),
        })
      }
      row[key] = toJson(value);
    } else {
      row[key] = prepareForStorage(value);
    }
  }

  return row;
}

