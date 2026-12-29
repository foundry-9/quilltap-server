/**
 * How a row of a registered table is stored and read back.
 *
 * The codecs come from the table's definition (`lib/database/tables/`). Reading
 * is strict: a column whose stored form is damaged is a {@link ColumnFault},
 * never a default, and the table layer (`./table`) makes an
 * `UnreadableColumnError` of it. Writing refuses a value the column could not
 * give back, with a `QueryTranslationError`.
 *
 * The collection (`./backends/sqlite/backend`) writes with the same codecs, and
 * reads with {@link decodeRowLeniently} until its callers have moved to the
 * table layer.
 *
 * What is read as "nothing there" is NULL, and in a JSON column the empty
 * string and `null` as well, which older rows hold. A compressed column may
 * hold plain text, and a vector column JSON text: rows from before the codec.
 *
 * @module lib/database/table-codec
 */

import { processSingleton } from '@/lib/utils/process-singleton';
import { parseJsonOr } from '@/lib/utils/safe-json';

import {
  blobToEmbedding,
  embeddingToBlob,
  hasQuantizedEmbeddingHeader,
  isQuantizedEmbeddingBlob,
  parseLegacyEmbeddingText,
} from './backends/sqlite/json-columns';
import { QueryTranslationError } from './query-translation-error';
import type { TableDefinition } from './tables';
import { blobToText, blobToTextStrict, textToBlob } from './text-compression';

/** What a statement binds. */
export type SqlValue = string | number | bigint | Buffer | null;

/** A definition's columns as sets, worked out once. */
export interface TablePlan {
  readonly table: string;
  /** Every column a statement may name, the extra ones included. */
  readonly columns: Pick<ReadonlySet<string>, 'has'>;
  /** The columns of a row as it is read: the schema's. */
  readonly rowColumns: readonly string[];
  readonly json: ReadonlySet<string>;
  readonly arrays: ReadonlySet<string>;
  readonly booleans: ReadonlySet<string>;
  readonly blobs: ReadonlySet<string>;
  readonly compressed: ReadonlySet<string>;
  /** Columns whose schema takes null and not undefined: a NULL there reads as null. */
  readonly keepsNull: ReadonlySet<string>;
  /**
   * The SQL a filter tests for a column, when that is not the column's name
   * with its table's: a path into a JSON column, in the collection's filters.
   */
  readonly sqlNameOf?: (column: string) => string;
}

const plans = processSingleton('database.tablePlans', () => new WeakMap<TableDefinition, TablePlan>());

export function planOf(definition: TableDefinition): TablePlan {
  let plan = plans.get(definition);
  if (!plan) {
    const { name, schema, columns, codecs } = definition;
    const accepts = (column: string, value: unknown): boolean => schema.shape[column].safeParse(value).success;
    const rowColumns = Object.keys(schema.shape);
    plan = {
      table: name,
      columns: new Set(columns),
      rowColumns,
      json: new Set(codecs.json),
      arrays: new Set(codecs.arrays),
      booleans: new Set(codecs.booleans),
      blobs: new Set(codecs.blobs),
      compressed: new Set(codecs.compressed),
      keepsNull: new Set(rowColumns.filter((column) => accepts(column, null) && !accepts(column, undefined))),
    };
    plans.set(definition, plan);
  }
  return plan;
}

/** Refuse a column the table does not have. */
export function requireColumn(plan: TablePlan, column: string): void {
  if (!plan.columns.has(column)) throw new QueryTranslationError(`"${plan.table}"."${column}" is not a column`);
}

// ============================================================================
// Reading
// ============================================================================

/** Why a stored column cannot be read. Never holds the value. */
export interface ColumnFault {
  readonly column: string;
  readonly why: string;
}

type Decoded = { readonly value: unknown } | { readonly why: string };

const parsed = (text: string): Decoded => {
  if (text === '') return { value: null };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { why: 'the stored text is not valid JSON' };
  }
};

function decodeVector(stored: unknown): Decoded {
  if (Buffer.isBuffer(stored)) {
    if (isQuantizedEmbeddingBlob(stored)) return { value: blobToEmbedding(stored) };
    // The codec would read these as raw floats.
    if (hasQuantizedEmbeddingHeader(stored)) return { why: 'the stored vector is not as long as its header says' };
    // Raw floats of four bytes each. The codec would drop what is left over.
    if (stored.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return { why: 'the stored bytes are not a vector' };
    const aligned = stored.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0;
    return { value: blobToEmbedding(aligned ? stored : Buffer.from(new Uint8Array(stored).buffer)) };
  }
  if (stored === '' || stored === 'null') return { value: null };
  const legacy = typeof stored === 'string' ? parseLegacyEmbeddingText(stored) : undefined;
  return legacy && legacy.every((item) => typeof item === 'number')
    ? { value: new Float32Array(legacy) }
    : { why: 'the stored text is not a vector' };
}

function decode(plan: TablePlan, column: string, stored: unknown): Decoded {
  // First, because a column may be compressed and JSON both: taken for JSON, its
  // bytes would be refused as what they are and never decompressed.
  if (plan.compressed.has(column)) {
    let text: string;
    try {
      text = blobToTextStrict(Buffer.isBuffer(stored) ? stored : String(stored));
    } catch {
      return { why: 'the stored bytes are not compressed text' };
    }
    return plan.json.has(column) ? parsed(text) : { value: text };
  }
  if (plan.blobs.has(column)) return decodeVector(stored);
  if (Buffer.isBuffer(stored)) return { why: 'bytes are stored in a column that holds none' };
  if (plan.json.has(column)) return typeof stored === 'string' ? parsed(stored) : { value: stored };
  if (plan.booleans.has(column)) {
    return typeof stored === 'number' ? { value: stored === 1 } : { why: 'the stored value is not 0 or 1' };
  }
  return { value: stored };
}

/**
 * The columns of a row as its schema's values, and what could not be read. A
 * column that could not be read is left out of `row`. Nothing is validated.
 */
export function decodeRow(
  plan: TablePlan,
  stored: Readonly<Record<string, unknown>>,
  columns: readonly string[],
): { row: Record<string, unknown>; faults: ColumnFault[] } {
  const row: Record<string, unknown> = {};
  const faults: ColumnFault[] = [];
  for (const column of columns) {
    const decoded: Decoded = stored[column] === null ? { value: null } : decode(plan, column, stored[column]);
    if ('why' in decoded) {
      faults.push({ column, why: decoded.why });
    } else {
      row[column] = decoded.value === null && !plan.keepsNull.has(column) ? undefined : decoded.value;
    }
  }
  return { row, faults };
}

/**
 * What can still be made of a stored value that {@link decode} refuses: the
 * text or the vector its bytes would be, nothing for text that is not JSON, and
 * otherwise the value as it is, for the schema to refuse.
 */
function salvage(plan: TablePlan, column: string, stored: unknown): unknown {
  if (plan.compressed.has(column)) {
    const text = blobToText(stored);
    return plan.json.has(column) ? parseJsonOr<unknown>(text, null) : text;
  }
  if (plan.blobs.has(column)) {
    // A copy, because raw floats are read where the memory is aligned for them.
    if (Buffer.isBuffer(stored)) return blobToEmbedding(Buffer.from(new Uint8Array(stored).buffer));
    return typeof stored === 'string' ? parseLegacyEmbeddingText(stored) : stored;
  }
  if (plan.json.has(column)) return typeof stored === 'string' ? undefined : stored;
  return plan.booleans.has(column) ? Boolean(stored) : stored;
}

/**
 * {@link decodeRow} for the collection, over every column the row was read
 * with. A damaged column is in `faults` and in `row` too, as {@link salvage}
 * reads it, so the caller must say that it is damaged. It goes with the
 * collection: new code reads through the table layer.
 */
export function decodeRowLeniently(
  plan: TablePlan,
  stored: Readonly<Record<string, unknown>>,
): { row: Record<string, unknown>; faults: ColumnFault[] } {
  const { row, faults } = decodeRow(plan, stored, Object.keys(stored));
  for (const { column } of faults) row[column] = salvage(plan, column, stored[column]) ?? undefined;
  return { row, faults };
}

// ============================================================================
// Writing
// ============================================================================

const kindOf = (value: unknown): string =>
  Array.isArray(value) ? 'a list'
    : value instanceof Date ? 'a Date'
      : ArrayBuffer.isView(value) ? 'bytes'
        : typeof value === 'object' ? 'an object'
          : Number.isNaN(value) ? 'NaN'
            : typeof value;

/** The refusal of a value where another kind belongs. Names the kind, never the value. */
export function wrongKind(plan: TablePlan, column: string, value: unknown, wants: string): QueryTranslationError {
  return new QueryTranslationError(`"${plan.table}"."${column}" takes ${wants}, not ${kindOf(value)}`);
}

/** One value as SQLite binds it, or undefined for a value it cannot bind. */
export function toSqlScalar(value: unknown): string | number | bigint | undefined {
  if (typeof value === 'boolean') return value ? 1 : 0;
  // SQLite stores and compares NaN as NULL.
  if (typeof value === 'number') return Number.isNaN(value) ? undefined : value;
  return typeof value === 'string' || typeof value === 'bigint' ? value : undefined;
}

/** A column's value as it is stored; null and undefined are NULL. */
export function encodeValue(plan: TablePlan, column: string, value: unknown): SqlValue {
  requireColumn(plan, column);
  if (value === null || value === undefined) return null;

  if (plan.blobs.has(column)) {
    if (Buffer.isBuffer(value)) return value;
    if (value instanceof Float32Array || (Array.isArray(value) && value.every((item) => typeof item === 'number'))) {
      return value.length === 0 ? null : embeddingToBlob(value);
    }
    throw wrongKind(plan, column, value, 'a vector');
  }

  let text: string | undefined;
  if (plan.json.has(column)) {
    // Answers undefined for a function or a symbol.
    text = JSON.stringify(value) as string | undefined;
    if (text === undefined) throw wrongKind(plan, column, value, 'JSON');
  } else if (plan.compressed.has(column)) {
    if (typeof value !== 'string') throw wrongKind(plan, column, value, 'text');
    text = value;
  }
  if (text !== undefined) return plan.compressed.has(column) ? textToBlob(text) : text;

  const scalar = value instanceof Date ? value.toISOString() : toSqlScalar(value);
  if (scalar === undefined) throw wrongKind(plan, column, value, 'one value');
  if (plan.booleans.has(column) && typeof scalar !== 'number') throw wrongKind(plan, column, value, 'a boolean');
  return scalar;
}

/** The named columns as they are stored. A key that holds undefined is not named. */
export function encodeColumns(plan: TablePlan, values: Readonly<Record<string, unknown>>): Map<string, SqlValue> {
  const encoded = new Map<string, SqlValue>();
  for (const [column, value] of Object.entries(values)) {
    if (value === undefined) requireColumn(plan, column);
    else encoded.set(column, encodeValue(plan, column, value));
  }
  return encoded;
}
