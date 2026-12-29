/**
 * SQLite Database Backend
 *
 * Implements the DatabaseBackend interface for SQLite using better-sqlite3.
 * Provides collection abstraction over SQLite tables with JSON column support.
 */

import { z } from 'zod';
import { Database as DatabaseType, Statement } from 'better-sqlite3';
import {
  DatabaseBackend,
  DatabaseCollection,
  DatabaseTransaction,
  ConnectionState,
  TypedQueryFilter,
  QueryFilter,
  QueryOptions,
  UpdateSpec,
  InsertResult,
  UpdateResult,
  DeleteResult,
  DisconnectOptions,
  DisconnectReport,
  SQLITE_CAPABILITIES,
} from '../../interfaces';
import { SQLiteConfig, loadSQLiteConfig, loadLLMLogsConfig, loadMountIndexConfig } from '../../config';
import { getSQLiteClient, closeSQLiteClient, isSQLiteConnected } from './client';
import { runIntegrityCheck, startPeriodicCheckpoints } from './protection';
import {
  createPhysicalBackup,
  createLLMLogsPhysicalBackup,
  createMountIndexPhysicalBackup,
  applyRetentionPolicy,
} from './physical-backup';
import { getLLMLogsSQLiteClient, closeLLMLogsSQLiteClient } from './llm-logs-client';
import { runLLMLogsIntegrityCheck, startLLMLogsPeriodicCheckpoints } from './llm-logs-protection';
import { getMountIndexSQLiteClient, closeMountIndexSQLiteClient } from './mount-index-client';
import { runMountIndexIntegrityCheck, startMountIndexPeriodicCheckpoints } from './mount-index-protection';
import {
  releaseActiveInstanceLock,
  registerInstanceLockShutdownHandler,
} from './instance-lock';
import { getInstanceLockPath } from '@/lib/paths';
import { acquireInstanceLockOrReport } from '@/lib/startup/instance-lock-conflict';
import {
  installProcessLifecycleHandlers,
  registerDatabaseTeardown,
  tearDownAndExit,
} from '@/lib/process-lifecycle';
import { generateDDL, classifySchemaColumns } from '../../schema-translator';
import {
  buildSelectQuery,
  buildSelectIdsQuery,
  buildCountQuery,
  buildUpdateQuery,
  buildDeleteQuery,
  type TableColumns,
} from './query-translator';
import { QueryTranslationError } from '../../query-translation-error';
import { DatabaseUnavailableError } from '../../repository-errors';
import { documentToRow, blobToEmbedding } from './json-columns';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { blobToText } from '@/lib/database/text-compression';
import { parseLegacyEmbeddingText } from '@/lib/embedding/float32-conversion';
import { logger } from '@/lib/logger';
import { needsLegacyOwner, withLegacyOwner } from '@/lib/database/legacy-owner-columns';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

// ============================================================================
// SQLite Collection Implementation
// ============================================================================

/**
 * Each connection's table columns, read from `PRAGMA table_info` — the live
 * table, so a column a migration added outside the Zod schema counts. Used
 * to refuse a filter, a sort or an update on a field that is not a column.
 * Cached per connection; a miss re-reads once, so a column added after the
 * first read is still found.
 */
const tableColumnCache = new WeakMap<DatabaseType, Map<string, Set<string>>>();

function readTableColumns(db: DatabaseType, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all() as Array<{ name: string }>;
  const columns = new Set(rows.map(r => r.name));
  let perDb = tableColumnCache.get(db);
  if (!perDb) {
    perDb = new Map();
    tableColumnCache.set(db, perDb);
  }
  perDb.set(table, columns);
  return columns;
}

/**
 * The live columns of one table, for one statement: a field the cached set
 * lacks re-reads the table, once. A table with no columns is not there;
 * nothing is refused for it, so that SQLite says `no such table`.
 */
function liveColumns(db: DatabaseType, table: string): TableColumns {
  let fresh: Set<string> | undefined;
  return {
    has(field: string): boolean {
      if ((fresh ?? tableColumnCache.get(db)?.get(table))?.has(field)) return true;
      fresh ??= readTableColumns(db, table);
      if (fresh.size === 0 || fresh.has(field)) return true;
      logger.debug('A query names a field that is not a column', { table, field });
      return false;
    },
  };
}

/**
 * SQLite implementation of DatabaseCollection
 */
export class SQLiteCollection<T = unknown> implements DatabaseCollection<T> {
  readonly name: string;
  private db: DatabaseType;
  private jsonColumns: Set<string>;
  private arrayColumns: Set<string>;
  private booleanColumns: Set<string>;
  private blobColumns: Set<string>;
  /** Large text/JSON columns stored brotli-compressed (lib/database/text-compression.ts). */
  private compressedColumns: Set<string>;

  constructor(db: DatabaseType, name: string, jsonColumns: string[] = [], arrayColumns: string[] = [], booleanColumns: string[] = [], blobColumns: string[] = [], compressedColumns: string[] = []) {
    this.db = db;
    this.name = name;
    this.jsonColumns = new Set(jsonColumns);
    this.arrayColumns = new Set(arrayColumns);
    this.booleanColumns = new Set(booleanColumns);
    this.blobColumns = new Set(blobColumns);
    this.compressedColumns = new Set(compressedColumns);
  }

  // The synchronous bodies. A method that reads and then writes uses these and
  // never the async ones: an await between its own statements would let
  // another chain change the row in between.

  private readOne(filter: QueryFilter, options?: QueryOptions): T | null {
    const query = buildSelectQuery(this.name, filter, { ...options, limit: 1 }, this.jsonColumns, this.arrayColumns, liveColumns(this.db, this.name));
    const row = this.db.prepare(query.sql).get(...query.params) as Record<string, unknown> | undefined;
    return row ? this.hydrateRow(row) : null;
  }

  /** The ids of the first `limit` matching rows, without reading the rows. */
  private readIds(filter: QueryFilter, limit: number): unknown[] {
    const query = buildSelectIdsQuery(this.name, filter, limit, this.jsonColumns, this.arrayColumns, liveColumns(this.db, this.name));
    return (this.db.prepare(query.sql).all(...query.params) as Array<{ id: unknown }>).map((row) => row.id);
  }

  /** Update every matching row; the number changed. */
  private runUpdate(filter: QueryFilter, update: UpdateSpec<T>): number {
    const query = buildUpdateQuery(this.name, filter, update as UpdateSpec<unknown>, this.jsonColumns, this.arrayColumns, this.blobColumns, this.compressedColumns, liveColumns(this.db, this.name));
    return this.db.prepare(query.sql).run(...query.params).changes;
  }

  /**
   * Find a single document
   */
  async findOne(filter: TypedQueryFilter<T>, options?: QueryOptions): Promise<T | null> {
    try {
      return this.readOne(filter as QueryFilter, options);
    } catch (error) {
      logger.error('SQLite findOne error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Find multiple documents
   */
  async find(filter: TypedQueryFilter<T>, options?: QueryOptions): Promise<T[]> {
    try {
      const query = buildSelectQuery(this.name, filter as QueryFilter, options, this.jsonColumns, this.arrayColumns, liveColumns(this.db, this.name));
      const rows = this.db.prepare(query.sql).all(...query.params) as Record<string, unknown>[];

      return rows.map(row => this.hydrateRow(row));
    } catch (error) {
      logger.error('SQLite find error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * The statement that stores one document, encoded for this table and not run.
   */
  encodeInsert(document: T): { sql: string; params: unknown[] } {
    // A legacy owner column no schema declares is filled here (lib/database/legacy-owner-columns.ts).
    const owned = withLegacyOwner(document as Record<string, unknown>, this.name, needsLegacyOwner(this.db, this.name));
    const row = documentToRow(owned, Array.from(this.jsonColumns), this.blobColumns, this.compressedColumns);
    const columns = Object.keys(row);
    const placeholders = columns.map(() => '?').join(', ');
    return {
      sql: `INSERT INTO "${this.name}" (${columns.map(c => `"${c}"`).join(', ')}) VALUES (${placeholders})`,
      params: Object.values(row),
    };
  }

  /**
   * Insert a single document
   */
  async insertOne(document: T): Promise<InsertResult> {
    try {
      const { sql, params } = this.encodeInsert(document);
      const result = this.db.prepare(sql).run(...params);

      return {
        insertedId: (document as Record<string, unknown>).id as string,
        acknowledged: result.changes > 0,
      };
    } catch (error) {
      logger.error('SQLite insertOne error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Insert multiple documents
   */
  async insertMany(documents: T[]): Promise<{ insertedIds: string[]; acknowledged: boolean }> {
    if (documents.length === 0) {
      return { insertedIds: [], acknowledged: true };
    }

    try {
      const insertedIds: string[] = [];
      // A legacy owner column no schema declares is filled here (lib/database/legacy-owner-columns.ts).
      const stampOwner = needsLegacyOwner(this.db, this.name);

      // One statement for each set of keys the rows have, and every value bound
      // by its column's name: a row may lack an optional key another one has.
      const statements = new Map<string, Statement>();
      const insertRow = (row: Record<string, unknown>): void => {
        const columns = Object.keys(row).sort();
        const list = columns.map(c => `"${c}"`).join(', ');
        let stmt = statements.get(list);
        if (!stmt) {
          stmt = this.db.prepare(`INSERT INTO "${this.name}" (${list}) VALUES (${columns.map(() => '?').join(', ')})`);
          statements.set(list, stmt);
        }
        stmt.run(...columns.map(c => row[c]));
      };

      const insertAll = this.db.transaction((docs: T[]) => {
        for (const document of docs) {
          const doc = withLegacyOwner(document as Record<string, unknown>, this.name, stampOwner);
          insertRow(documentToRow(doc, Array.from(this.jsonColumns), this.blobColumns, this.compressedColumns));
          insertedIds.push(doc.id as string);
        }
      });

      insertAll(documents);
      logger.debug('SQLite insertMany', { table: this.name, rows: insertedIds.length, keySets: statements.size });
      return { insertedIds, acknowledged: true };
    } catch (error) {
      logger.error('SQLite insertMany error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Update a single document. A filter that matches two rows is refused
   * before anything is written: it does not say which one is meant.
   */
  async updateOne(filter: TypedQueryFilter<T>, update: UpdateSpec<T>): Promise<UpdateResult> {
    try {
      const matched = this.readIds(filter as QueryFilter, 2);
      if (matched.length === 0) {
        return { matchedCount: 0, modifiedCount: 0, acknowledged: true };
      }
      if (matched.length > 1) {
        throw new QueryTranslationError(
          `updateOne on "${this.name}" matches more than one row (filter on ${Object.keys(filter).join(', ')}); nothing was written`
        );
      }

      const changes = this.runUpdate(filter as QueryFilter, update);

      return {
        matchedCount: changes > 0 ? 1 : 0,
        modifiedCount: changes,
        acknowledged: true,
      };
    } catch (error) {
      logger.error('SQLite updateOne error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Update multiple documents
   */
  async updateMany(filter: TypedQueryFilter<T>, update: UpdateSpec<T>): Promise<UpdateResult> {
    try {
      const changes = this.runUpdate(filter as QueryFilter, update);

      return {
        matchedCount: changes,
        modifiedCount: changes,
        acknowledged: true,
      };
    } catch (error) {
      logger.error('SQLite updateMany error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Find and update a document, returning the result
   */
  async findOneAndUpdate(
    filter: TypedQueryFilter<T>,
    update: UpdateSpec<T>,
    options?: { returnDocument?: 'before' | 'after'; sort?: import('../../interfaces').SortSpec }
  ): Promise<T | null> {
    try {
      const returnAfter = options?.returnDocument !== 'before';

      // Always find the document first to get its ID
      // This is needed for returnDocument: 'after' since the filter may not match post-update
      const before = this.readOne(filter as QueryFilter, options?.sort ? { sort: options.sort } : undefined);

      if (!before) {
        return null;
      }

      const doc = before as Record<string, unknown>;
      const docId = doc.id;

      // Perform the update using the document's ID for precision
      if (this.runUpdate({ id: docId } as QueryFilter, update) === 0) {
        return null;
      }

      // Return the appropriate document
      if (returnAfter) {
        // Find by ID since the original filter may no longer match after update
        return this.readOne({ id: docId } as QueryFilter);
      }

      return before;
    } catch (error) {
      logger.error('SQLite findOneAndUpdate error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Delete a single document
   */
  async deleteOne(filter: TypedQueryFilter<T>): Promise<DeleteResult> {
    try {
      // First find the document to ensure we only delete one
      const [id] = this.readIds(filter as QueryFilter, 1);
      if (id === undefined) {
        return { deletedCount: 0, acknowledged: true };
      }

      // Delete by the document's ID
      const sql = `DELETE FROM "${this.name}" WHERE "id" = ?`;
      const result = this.db.prepare(sql).run(id);
      return {
        deletedCount: result.changes,
        acknowledged: true,
      };
    } catch (error) {
      logger.error('SQLite deleteOne error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Delete multiple documents
   */
  async deleteMany(filter: TypedQueryFilter<T>): Promise<DeleteResult> {
    try {
      const query = buildDeleteQuery(this.name, filter as QueryFilter, this.jsonColumns, this.arrayColumns, liveColumns(this.db, this.name));
      const result = this.db.prepare(query.sql).run(...query.params);

      return {
        deletedCount: result.changes,
        acknowledged: true,
      };
    } catch (error) {
      logger.error('SQLite deleteMany error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Count documents matching filter
   */
  async countDocuments(filter?: TypedQueryFilter<T>): Promise<number> {
    try {
      const query = buildCountQuery(this.name, (filter ?? {}) as QueryFilter, this.jsonColumns, this.arrayColumns, liveColumns(this.db, this.name));

      const result = this.db.prepare(query.sql).get(...query.params) as { count: number };

      return result.count;
    } catch (error) {
      logger.error('SQLite countDocuments error', {
        table: this.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Check if any documents match filter
   */
  async exists(filter: TypedQueryFilter<T>): Promise<boolean> {
    const count = await this.countDocuments(filter);
    return count > 0;
  }

  /**
   * Hydrate a row from SQLite to a document
   * Converts:
   * - JSON columns (stored as strings) back to objects/arrays
   * - Integer booleans (0/1) back to true/false
   * - null JSON objects to undefined (Zod .optional() expects undefined, not null)
   * - null booleans to undefined (for .optional() boolean fields)
   */
  private hydrateRow(row: Record<string, unknown>): T {
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(row)) {
      // Skip MongoDB _id field if somehow present
      if (key === '_id') continue;

      // Compressed text columns are decoded FIRST, before the JSON and BLOB
      // branches can misread the bytes. Without this a compressed value would
      // fall into the JSON-column branch below and, being a Buffer, be
      // decoded as a Float32 embedding.
      if (this.compressedColumns.has(key)) {
        const text = blobToText(value);
        if (text === null) {
          result[key] = undefined;
        } else if (this.jsonColumns.has(key)) {
          const parsed = parseJsonOr<unknown>(text, null);
          if (parsed === null && text !== '' && text !== 'null') {
            logger.warn('Corrupted JSON in compressed column', {
              table: this.name,
              column: key,
            });
          }
          result[key] = parsed === null ? undefined : parsed;
        } else {
          result[key] = text;
        }
        continue;
      }

      // BLOB columns: convert Buffer back to number[]
      if (this.blobColumns.has(key)) {
        if (Buffer.isBuffer(value)) {
          result[key] = blobToEmbedding(value);
        } else if (value === null) {
          result[key] = undefined;
        } else {
          // Legacy: might still be JSON text during migration transition.
          // Handles both the JSON-array shape and the index-keyed object shape
          // left by JSON.stringify(Float32Array) on very old rows.
          if (typeof value === 'string') {
            result[key] = parseLegacyEmbeddingText(value);
          } else {
            result[key] = value;
          }
        }
        continue;
      }

      // Check if this is a boolean column (from schema metadata or naming convention)
      const isBoolean = this.booleanColumns.has(key) ||
        key.startsWith('is') ||
        key === 'enabled' ||
        key === 'active' ||
        key === 'npc';  // Known boolean field

      // Parse JSON columns - null JSON values become undefined for Zod .optional() compatibility
      if (this.jsonColumns.has(key)) {
        if (value === null) {
          result[key] = undefined;  // null JSON object → undefined for .optional() schemas
        } else if (typeof value === 'string') {
          // parseJsonOr handles corrupted/truncated JSON gracefully
          // Returns null for empty strings or parse failures - convert to undefined for .optional() schemas
          const parsed = parseJsonOr<unknown>(value, null);
          if (parsed === null && value !== '' && value !== 'null') {
            // Non-empty string that failed to parse - likely corrupted data
            logger.warn('Corrupted JSON in column, using default', {
              table: this.name,
              column: key,
              valueLength: value.length,
            });
          }
          result[key] = parsed === null ? undefined : parsed;
        } else if (Buffer.isBuffer(value)) {
          // BLOB value in a JSON column — this happens when a column was converted
          // from JSON text to BLOB storage (e.g., embeddings) but blob columns weren't
          // registered for this collection. Deserialize as Float32 embedding.
          result[key] = blobToEmbedding(value);
        } else {
          result[key] = value;  // Already parsed (shouldn't happen, but handle gracefully)
        }
      } else if (isBoolean) {
        // Handle boolean columns - SQLite stores as INTEGER (0/1) or NULL
        if (value === null) {
          result[key] = undefined;  // null boolean → undefined for .optional() schemas
        } else if (typeof value === 'number') {
          result[key] = value === 1;
        } else {
          result[key] = Boolean(value);  // Fallback conversion
        }
      } else if (typeof value === 'number') {
        result[key] = value;
      } else if (Buffer.isBuffer(value)) {
        // Unexpected Buffer in a non-blob, non-JSON column — decode as Float32 BLOB.
        // This handles timing issues where blob columns haven't been registered yet.
        logger.trace('Buffer in non-blob column, decoding as Float32', {
          table: this.name,
          column: key,
          byteLength: value.byteLength,
        });
        result[key] = blobToEmbedding(value);
      } else {
        // Convert null to undefined for Zod .optional() compatibility
        // (.nullable().optional() also accepts undefined, so this is safe for all schemas)
        result[key] = value === null ? undefined : value;
      }
    }

    return result as T;
  }

}

// ============================================================================
// SQLite Backend Implementation
// ============================================================================

/**
 * The lifecycle steps of one sibling database (the LLM logs, the mount
 * index), as `connect()` and `disconnect()` run them. Each step is the
 * database's own exported function, named here rather than reached through
 * the shared sibling modules, because those per-database modules are the
 * seams callers and tests know.
 */
interface SiblingDatabaseLifecycle {
  loadConfig: () => SQLiteConfig;
  open: (config: SQLiteConfig) => DatabaseType | null;
  runIntegrityCheck: (db: DatabaseType) => boolean;
  startPeriodicCheckpoints: (db: DatabaseType) => void;
  createPhysicalBackup: (db: DatabaseType) => Promise<string | null>;
  /** False when the close failed (it logs and never throws). */
  close: () => boolean;
  words: {
    /** The database's name in a {@link DisconnectReport}. */
    name: string;
    initFailed: string;
    backupFailed: string;
    closeFailed: string;
  };
}

/**
 * The sibling databases, in the order `connect()` opens them and every close
 * — `disconnect()` and the process teardown alike — closes them: the LLM
 * logs, then the mount index.
 *
 * `connect()` opens all three databases, so a close must close all three —
 * otherwise a teardown leaves a sibling pointing at a file that a caller may
 * be about to replace underneath it (bug 64). A database added here is opened
 * and closed by both.
 */
const SIBLING_LIFECYCLES: readonly SiblingDatabaseLifecycle[] = [
  {
    loadConfig: loadLLMLogsConfig,
    open: getLLMLogsSQLiteClient,
    runIntegrityCheck: runLLMLogsIntegrityCheck,
    startPeriodicCheckpoints: startLLMLogsPeriodicCheckpoints,
    createPhysicalBackup: createLLMLogsPhysicalBackup,
    close: closeLLMLogsSQLiteClient,
    words: {
      name: 'LLM logs',
      initFailed: 'Failed to initialize LLM logs database — logs will be unavailable',
      backupFailed: 'LLM logs startup physical backup failed',
      closeFailed: 'Error closing LLM logs database',
    },
  },
  {
    loadConfig: loadMountIndexConfig,
    open: getMountIndexSQLiteClient,
    runIntegrityCheck: runMountIndexIntegrityCheck,
    startPeriodicCheckpoints: startMountIndexPeriodicCheckpoints,
    // Database-backed document stores keep all of their bytes here, so this
    // is user data and must be part of the backup sweep.
    createPhysicalBackup: createMountIndexPhysicalBackup,
    close: closeMountIndexSQLiteClient,
    words: {
      name: 'mount index',
      initFailed: 'Failed to initialize mount index database — document mounts will be unavailable',
      backupFailed: 'Mount index startup physical backup failed',
      closeFailed: 'Error closing mount index database',
    },
  },
];

/**
 * SQLite Database Backend implementation
 */
export class SQLiteBackend implements DatabaseBackend {
  readonly type = 'sqlite' as const;
  readonly capabilities = SQLITE_CAPABILITIES;

  private config: SQLiteConfig;
  private db: DatabaseType | null = null;
  private _state: ConnectionState = 'disconnected';
  private collectionSchemas: Map<string, z.ZodType> = new Map();
  private collectionJsonColumns: Map<string, string[]> = new Map();
  private collectionArrayColumns: Map<string, string[]> = new Map();
  private collectionBooleanColumns: Map<string, string[]> = new Map();
  private collectionBlobColumns: Map<string, string[]> = new Map();
  private collectionCompressedColumns: Map<string, string[]> = new Map();

  constructor(config?: SQLiteConfig) {
    this.config = config || loadSQLiteConfig();
  }

  get state(): ConnectionState {
    return this._state;
  }

  /**
   * Connect to the database
   */
  async connect(): Promise<void> {
    if (this._state === 'connected' && this.db) {
      return;
    }

    this._state = 'connecting';

    try {
      // Acquire the instance lock before opening the database.
      // This prevents two processes from writing to the same SQLCipher
      // database simultaneously, which causes WAL corruption. A refusal is
      // logged with the holder only when there is one (kind 'held') and
      // handed to the startup state for the lock-conflict screen.
      acquireInstanceLockOrReport(getInstanceLockPath(), 'open the database');

      this.db = getSQLiteClient(this.config);
      this._state = 'connected';

      // The forked job child opens the databases to read and nothing more.
      // The parent is the only writer and owns all of the upkeep — integrity
      // checks, checkpoint timers, the startup backups and their retention
      // pass — and the process's shutdown. Run here, every fork scanned three
      // databases, started three timers and could write a backup or delete
      // old ones (#404).
      if (isJobChild()) {
        this.openSiblings({ upkeep: false });
        logger.info('SQLite backend connected read-only in the job child', { path: this.config.path });
        return;
      }

      this.registerProcessTeardown();

      // Run integrity check (synchronous, logs result but doesn't block startup)
      runIntegrityCheck(this.db);

      // Start periodic WAL checkpoints
      startPeriodicCheckpoints(this.db);

      // Create a physical backup on startup (async, non-blocking)
      const db = this.db;
      createPhysicalBackup(db)
        .then(() => applyRetentionPolicy())
        .catch((error) => {
          logger.error('Startup physical backup or retention policy failed', {
            error: getErrorMessage(error),
          });
        });

      // Initialize the dedicated sibling databases, the LLM logs and then the
      // mount index (failure of either is non-fatal)
      this.openSiblings({ upkeep: true });

      logger.info('SQLite backend connected', { path: this.config.path });
    } catch (error) {
      this._state = 'error';
      logger.error('Failed to connect SQLite backend', {
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Open the sibling databases in `SIBLING_LIFECYCLES` order. With `upkeep`
   * (the parent), each one that opens is also integrity-checked, given its
   * checkpoint timer and backed up; without it (the job child, whose
   * connections are read-only) it is only opened. A sibling's failure is
   * logged and never thrown: the main database is fine, only that sibling is
   * affected.
   */
  private openSiblings({ upkeep }: { upkeep: boolean }): void {
    for (const sibling of SIBLING_LIFECYCLES) {
      try {
        const siblingConfig = sibling.loadConfig();
        const siblingDb = sibling.open(siblingConfig);

        if (siblingDb && upkeep) {
          sibling.runIntegrityCheck(siblingDb);
          sibling.startPeriodicCheckpoints(siblingDb);

          // Create a physical backup of the sibling DB (async, non-blocking)
          sibling.createPhysicalBackup(siblingDb).catch((error) => {
            logger.error(sibling.words.backupFailed, {
              error: getErrorMessage(error),
            });
          });
        }
      } catch (error) {
        logger.error(sibling.words.initFailed, {
          error: getErrorMessage(error),
        });
        // Do NOT rethrow — main DB is fine, only this sibling is affected
      }
    }
  }

  /**
   * Give the process lifecycle this backend's close as its teardown (replacing
   * start-up's provisional one), point the instance-lock heartbeat's lock-loss
   * exit at the lifecycle's tear-down-and-exit, and
   * install the process's stop and fatal handlers (once per process;
   * `server/main.ts` normally has already). Parent only.
   */
  private registerProcessTeardown(): void {
    registerDatabaseTeardown((reason) => this.closeAll(reason));
    registerInstanceLockShutdownHandler(() => tearDownAndExit('instance lock lost'));
    installProcessLifecycleHandlers();
    logger.debug('SQLite backend registered as the process teardown', { path: this.config.path });
  }

  /**
   * Close every database in the one order — the LLM logs, the mount index,
   * then main — and release the instance lock last. Shared by `disconnect()`
   * and the process teardown, so the two cannot close in different orders.
   *
   * `releaseLock: false` is for a pause, not an exit (`suspendDatabase()`: a
   * locked instance, first-run encryption): the databases close but the lock
   * and its heartbeat stay, because this process is still running and will
   * open them again. Released there, a second Quilltap could claim the data
   * directory while this one sat locked (#422).
   *
   * Never throws: a close that fails is logged and the next step still runs,
   * so the lock is released whatever happened before it (#411). Leaves the
   * backend disconnected, so `requireDb()` will not reopen behind a teardown.
   *
   * @returns the names of the databases whose close failed: their handles are
   *   let go of but may still be open on the files.
   */
  private closeAll(reason: string, { releaseLock = true }: { releaseLock?: boolean } = {}): string[] {
    logger.debug('Closing the SQLite databases', { reason, releaseLock, path: this.config.path });
    const closeFailures: string[] = [];

    for (const sibling of SIBLING_LIFECYCLES) {
      try {
        if (!sibling.close()) closeFailures.push(sibling.words.name);
      } catch (error) {
        closeFailures.push(sibling.words.name);
        logger.error(sibling.words.closeFailed, {
          reason,
          error: getErrorMessage(error),
        });
      }
    }

    try {
      if (!closeSQLiteClient()) closeFailures.push('main');
    } catch (error) {
      // closeSQLiteClient does not throw; this keeps the lock release below
      // unconditional all the same.
      closeFailures.push('main');
      logger.error('Error closing the main database', {
        reason,
        error: getErrorMessage(error),
      });
    }
    this.db = null;
    this._state = 'disconnected';

    if (releaseLock) {
      try {
        releaseActiveInstanceLock();
      } catch (error) {
        logger.error('Error releasing the instance lock', {
          reason,
          error: getErrorMessage(error),
        });
      }
    } else {
      logger.debug('Keeping the instance lock and its heartbeat: the databases are closed, the process is not leaving', {
        reason,
      });
    }

    if (closeFailures.length > 0) {
      logger.warn('Some SQLite databases did not close cleanly', { reason, closeFailures });
    }
    return closeFailures;
  }

  /**
   * Disconnect from the database: close all three databases and release the
   * instance lock (see `closeAll`). With `keepInstanceLock` the lock and its
   * heartbeat stay — the caller is pausing, and the `connect()` that follows
   * re-enters this process's own lock record. Never rejects; a close that
   * failed is named in the report.
   */
  async disconnect({ keepInstanceLock = false }: DisconnectOptions = {}): Promise<DisconnectReport> {
    const closeFailures = this.closeAll(keepInstanceLock ? 'suspend' : 'disconnect', {
      releaseLock: !keepInstanceLock,
    });
    logger.info('SQLite backend disconnected', { closeFailures, keepInstanceLock });
    return { closeFailures };
  }

  /**
   * Check if connected
   */
  async isConnected(): Promise<boolean> {
    return this._state === 'connected' && isSQLiteConnected();
  }

  /**
   * Return the live better-sqlite3 handle, self-healing a handle that was
   * closed behind the backend's back.
   *
   * The backend caches its handle at connect time. If someone closes the
   * underlying client out-of-band — `closeSQLiteClient()` called directly
   * rather than through `disconnect()` — every subsequent operation throws
   * `TypeError: The database connection is not open` for the life of the
   * process, because nothing tells the backend to let go (bug 64). When the
   * backend still believes it is connected but its handle is shut, re-fetch
   * from the client singleton instead of handing out a corpse.
   *
   * Deliberately does NOT reopen while `_state` is anything other than
   * `'connected'`: a suspended backend (see `suspendDatabase()`) is mid-way
   * through having its database files replaced, and reopening there would
   * bind to the pre-swap inode. The process teardown closes through
   * `closeAll`, which leaves the backend disconnected, so nothing reopens a
   * database — without the instance lock — once the process is on its way out
   * (#411).
   */
  private requireDb(): DatabaseType {
    const db = this.db;

    if (db && db.open) {
      return db;
    }

    if (db && this._state === 'connected') {
      logger.warn('SQLite handle was closed out-of-band — reopening', {
        path: this.config.path,
      });

      const fresh = getSQLiteClient(this.config);
      if (!fresh.open) {
        this.db = null;
        this._state = 'disconnected';
        throw new DatabaseUnavailableError('SQLite backend not connected');
      }

      this.db = fresh;
      return fresh;
    }

    throw new DatabaseUnavailableError('SQLite backend not connected');
  }

  /**
   * Get a collection by name
   */
  /**
   * Register columns that should be stored as Float32 BLOBs instead of JSON text.
   * Call this before using getCollection for tables with embedding columns.
   */
  registerBlobColumns(tableName: string, columns: string[]): void {
    const existing = this.collectionBlobColumns.get(tableName) || [];
    const merged = [...new Set([...existing, ...columns])];
    this.collectionBlobColumns.set(tableName, merged);
  }

  /**
   * Register large text (or JSON) columns to be stored brotli-compressed.
   * Call this before using getCollection for the table.
   *
   * Reads tolerate plaintext, so registering a column does not require a
   * migration — existing rows keep working and only new writes compress.
   * See `lib/database/text-compression.ts`.
   */
  registerCompressedColumns(tableName: string, columns: string[]): void {
    const existing = this.collectionCompressedColumns.get(tableName) || [];
    const merged = [...new Set([...existing, ...columns])];
    this.collectionCompressedColumns.set(tableName, merged);
  }

  getCollection<T = unknown>(name: string): DatabaseCollection<T> {
    const db = this.requireDb();

    const jsonColumns = this.collectionJsonColumns.get(name) || [];
    const arrayColumns = this.collectionArrayColumns.get(name) || [];
    const booleanColumns = this.collectionBooleanColumns.get(name) || [];
    const blobColumns = this.collectionBlobColumns.get(name) || [];
    const compressedColumns = this.collectionCompressedColumns.get(name) || [];

    return new SQLiteCollection<T>(db, name, jsonColumns, arrayColumns, booleanColumns, blobColumns, compressedColumns);
  }

  /**
   * Ensure a collection (table) exists with the specified schema
   */
  async ensureCollection(name: string, schema: z.ZodType): Promise<void> {
    const db = this.requireDb();

    try {
      // Store the schema for later use
      this.collectionSchemas.set(name, schema);

      // Execute DDL — except on a read-only connection (the job child), which
      // may not write and need not: the parent is the only writer and runs the
      // same idempotent DDL on its own first access. On a fresh instance the
      // child can reach a collection first, and an index the migrations never
      // made (conversation_chunks' createdAt index) made every such access
      // throw "attempt to write a readonly database" and skip the column
      // registration below, so the child's later reads were misparsed.
      if (db.readonly) {
        logger.debug('Skipping collection DDL on a read-only connection', { table: name });
      } else {
        for (const sql of generateDDL(name, schema)) {
          db.exec(sql);
        }
      }

      // Detect JSON, array, and boolean columns from schema
      const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, schema);

      this.collectionJsonColumns.set(name, jsonColumns);
      this.collectionArrayColumns.set(name, arrayColumns);
      this.collectionBooleanColumns.set(name, booleanColumns);
    } catch (error) {
      logger.error('Failed to ensure collection', {
        table: name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * List all collections (tables)
   */
  async listCollections(): Promise<string[]> {
    const db = this.requireDb();

    try {
      const result = db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `).all() as { name: string }[];

      return result.map(r => r.name);
    } catch (error) {
      logger.error('Failed to list collections', {
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Execute a raw SQL query
   */
  async rawQuery<R = unknown>(query: string, params: unknown[] = []): Promise<R> {
    const db = this.requireDb();

    try {
      // Determine if this is a row-returning statement. CTEs (`WITH ...`)
      // and EXPLAINs are row-returning despite not starting with SELECT —
      // routing them through `.run()` returns a RunResult, not rows, which
      // any caller iterating the result will choke on.
      const trimmed = query.trim().toUpperCase();
      const isRowReturning =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        trimmed.startsWith('WITH') ||
        trimmed.startsWith('EXPLAIN');
      if (isRowReturning) {
        return db.prepare(query).all(...params) as R;
      } else {
        return db.prepare(query).run(...params) as R;
      }
    } catch (error) {
      logger.error('Raw query failed', {
        sqlLength: query.length,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Begin a transaction
   */
  async beginTransaction(): Promise<DatabaseTransaction> {
    const db = this.requireDb();

    // SQLite transactions in better-sqlite3 are handled via the transaction() method
    // For the interface compliance, we provide a wrapper
    return new SQLiteTransaction(
      db,
      this.collectionJsonColumns,
      this.collectionBooleanColumns,
      this.collectionBlobColumns,
      this.collectionCompressedColumns,
    );
  }

  /**
   * Run a health check
   */
  async healthCheck(): Promise<{ healthy: boolean; latencyMs: number; message?: string }> {
    const startTime = Date.now();

    try {
      if (!this.db) {
        return {
          healthy: false,
          latencyMs: Date.now() - startTime,
          message: 'Database not connected',
        };
      }

      // Simple query to verify connection
      this.db.prepare('SELECT 1').get();

      return {
        healthy: true,
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        healthy: false,
        latencyMs: Date.now() - startTime,
        message: getErrorMessage(error),
      };
    }
  }
}

// ============================================================================
// SQLite Transaction Implementation
// ============================================================================

/**
 * SQLite Transaction wrapper
 */
class SQLiteTransaction implements DatabaseTransaction {
  private db: DatabaseType;
  private committed = false;
  private rolledBack = false;
  private jsonColumns: Map<string, string[]>;
  private booleanColumns: Map<string, string[]>;
  private blobColumns: Map<string, string[]>;
  private compressedColumns: Map<string, string[]>;

  constructor(
    db: DatabaseType,
    jsonColumns: Map<string, string[]>,
    booleanColumns: Map<string, string[]>,
    blobColumns: Map<string, string[]> = new Map(),
    compressedColumns: Map<string, string[]> = new Map(),
  ) {
    this.db = db;
    this.jsonColumns = jsonColumns;
    this.booleanColumns = booleanColumns;
    this.blobColumns = blobColumns;
    this.compressedColumns = compressedColumns;
    // Start the transaction
    this.db.exec('BEGIN IMMEDIATE');
  }

  async commit(): Promise<void> {
    if (this.committed || this.rolledBack) {
      throw new Error('Transaction already ended');
    }
    this.db.exec('COMMIT');
    this.committed = true;
  }

  async rollback(): Promise<void> {
    if (this.committed || this.rolledBack) {
      throw new Error('Transaction already ended');
    }
    // SQLite ends the transaction itself on some failures (a full disk, an I/O
    // error). A second ROLLBACK would throw and hide the error that caused it.
    if (this.db.inTransaction) {
      this.db.exec('ROLLBACK');
    } else {
      logger.debug('SQLite had already rolled the transaction back');
    }
    this.rolledBack = true;
  }

  /**
   * Collections handed out inside a transaction carry the SAME codec
   * registrations as `SQLiteBackend.getCollection`. Omitting the compressed
   * set here would let a write made inside `withTransaction` bypass the codec
   * and store plaintext into a column every reader expects to be able to
   * decode — a silent, per-write-path hole in what is meant to be a
   * chokepoint.
   */
  getCollection<T = unknown>(name: string): DatabaseCollection<T> {
    const jsonCols = this.jsonColumns.get(name) || [];
    const boolCols = this.booleanColumns.get(name) || [];
    const blobCols = this.blobColumns.get(name) || [];
    const compressedCols = this.compressedColumns.get(name) || [];
    return new SQLiteCollection<T>(this.db, name, jsonCols, [], boolCols, blobCols, compressedCols);
  }
}

// ============================================================================
// Factory Function
// ============================================================================

/**
 * Create a new SQLite backend instance
 */
export async function createSQLiteBackend(config?: SQLiteConfig): Promise<SQLiteBackend> {
  const backend = new SQLiteBackend(config);
  await backend.connect();
  return backend;
}
