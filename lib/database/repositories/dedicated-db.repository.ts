/**
 * Abstract Dedicated-Database Repository
 *
 * Base class for repositories whose table lives in one of the dedicated
 * SQLite databases (the mount index or the LLM logs file) rather than the
 * main database. Ten repositories used to carry a private copy of the same
 * `getCollection()` override — acquire the raw connection, run the table's
 * DDL once behind a private flag, classify the schema's JSON / array /
 * boolean columns on every call, build a `SQLiteCollection` — plus some two
 * dozen `const db = getRaw…(); if (!db) return fallback;` preambles in front
 * of raw SQL. This class is that copy, written once.
 *
 * - `getCollection()` acquires the connection through `acquireDb` (which
 *   throws while the database is degraded or uninitialized, so every
 *   `safeQuery` fallback in the subclass kicks in), ensures the table once
 *   per instance, caches the column classification once per instance and
 *   returns a `SQLiteCollection`.
 * - `onTableEnsured(db)` is the hook for a subclass's extra DDL — indexes,
 *   `ALTER TABLE` migrations, case-collision repairs. It runs inside the
 *   same guarded block as the generated DDL, before the table counts as
 *   ensured, so a failure there is logged, rethrown, and retried on the next
 *   access.
 * - `afterTableReady(db)` runs once, after the table counts as ensured. It
 *   exists for work that re-enters this repository (the folder backfill
 *   calls `ensureFolderPath`, which calls back into `getCollection`): with
 *   the flag already set, the re-entrant call gets a working collection
 *   instead of recursing into the hook forever.
 * - `withRawDb(fallback, fn, …)` is the one preamble for raw SQL: it applies
 *   the degraded / uninitialized guard (returning `fallback` quietly, as the
 *   hand-rolled `if (!db) return` sites did), ensures the table, and runs
 *   `fn` inside `safeQuery`. In `'rethrow'` mode, and inside
 *   `withStrictRepositoryFailures`, both failures throw: a database that
 *   cannot be opened is no more "nothing there" than a query that fails.
 * - `ensureRawDb()` is `withRawDb` without the fallback — the connection or
 *   a throw — for writers that must fail loudly when the database is gone.
 * - `verifyStructure()` is the boot-time check (bug 176): the same ensure a
 *   first read runs, with no fallback, plus a shape check the
 *   `IF NOT EXISTS` DDL cannot make. It answers what is wrong, or null.
 *
 * The parent process is the only writer of any of these databases; a forked
 * job child reaches the same repositories through a proxy that buffers the
 * writes by repository key (`lib/background-jobs/host/write-partition.ts`
 * routes them by `dbTarget`), over connections opened read-only. On such a
 * handle the table ensure runs neither the DDL nor either hook: the parent
 * runs them on its own first access (#404).
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { BaseEntity, DatabaseCollection } from '../interfaces';
import { SQLiteCollection } from '../backends/sqlite/backend';
import { generateDDL, classifySchemaColumns } from '../schema-translator';
import { AbstractBaseRepository, RepositoryDbTarget } from './base.repository';
import { getErrorMessage } from '@/lib/error-utils';
import { findTableShapeProblem } from '../table-shape';
import { isReadOnlyHandle } from './mount-index-case-repair';
import { sqlInList } from '../backends/sqlite/in-list';
import { strictRepositoryFailuresActive } from './strict-failures';

/** The dedicated databases a repository can live in — everything but main. */
export type DedicatedDbTarget = Exclude<RepositoryDbTarget, 'main'>;

/** Human-readable database names for log lines (`… table in mount index database`). */
const DB_LABELS: Record<DedicatedDbTarget, string> = {
  mountIndex: 'mount index',
  llmLogs: 'LLM logs',
};

/** Constructor options for {@link AbstractDedicatedDbRepository}. */
export interface DedicatedDbOptions {
  /** Which dedicated database the table lives in. */
  dbTarget: DedicatedDbTarget;
  /**
   * Hand back the raw connection, or throw when the database is degraded or
   * not initialized (`requireMountIndexDb` / `requireLLMLogsDb`).
   */
  acquireDb: () => DatabaseType;
  /**
   * Columns stored as raw BLOBs (Float32 embedding vectors). Without this the
   * collection would JSON-serialize a `Float32Array` into an index-keyed
   * object that no later read can decode.
   */
  blobColumns?: string[];
  /** Columns stored brotli-compressed (see `lib/database/text-compression.ts`). */
  compressedColumns?: string[];
}

/**
 * How {@link AbstractDedicatedDbRepository.withRawDb} treats a failure, of the
 * query or of opening the database: `'fallback'` logs and returns the
 * fallback (unless a strict scope is open), `'rethrow'` logs and throws as a
 * read does (`safeQuery`), and `'write'` logs and throws it as it is
 * (`safeWrite`).
 */
export type RawDbFailureMode = 'fallback' | 'rethrow' | 'write';

type ColumnKinds = ReturnType<typeof classifySchemaColumns>;

export abstract class AbstractDedicatedDbRepository<T extends BaseEntity> extends AbstractBaseRepository<T> {
  override readonly dbTarget: DedicatedDbTarget;
  private readonly acquireDb: () => DatabaseType;
  private readonly blobColumns: string[];
  private readonly compressedColumns: string[];
  private tableEnsured = false;
  private columnKinds: ColumnKinds | null = null;

  constructor(collectionName: string, schema: z.ZodType, options: DedicatedDbOptions) {
    super(collectionName, schema);
    this.dbTarget = options.dbTarget;
    this.acquireDb = options.acquireDb;
    this.blobColumns = options.blobColumns ?? [];
    this.compressedColumns = options.compressedColumns ?? [];
  }

  // ============================================================================
  // Hooks
  // ============================================================================

  /**
   * Extra DDL to run right after the generated `CREATE TABLE` / `CREATE INDEX`
   * statements, once per instance: indexes the schema cannot express, inline
   * `ALTER TABLE` migrations, repair scans. Runs before the table counts as
   * ensured, inside the block whose failure is logged and rethrown.
   */
  protected onTableEnsured(_db: DatabaseType): void {
    // Nothing by default.
  }

  /**
   * Work to run once, after the table counts as ensured. Anything here that
   * calls back into this repository (directly or through another repository)
   * finds a ready collection rather than re-entering the init block.
   */
  protected async afterTableReady(_db: DatabaseType): Promise<void> {
    // Nothing by default.
  }

  // ============================================================================
  // Connection + table
  // ============================================================================

  /**
   * Ensure the table (and the subclass's extras) exist. The flag is set
   * BEFORE `afterTableReady` runs, deliberately — see the class doc.
   *
   * On a handle that must not be written — a read-only connection, or any
   * connection in the job child — it runs nothing: not the generated DDL,
   * not `onTableEnsured` (the `ALTER TABLE` migrations, repair scans), not
   * `afterTableReady` (the folder backfill and its `user_version` bump). The
   * parent, the only writer, runs all three on its own first access.
   */
  private async ensureTable(db: DatabaseType): Promise<void> {
    if (this.tableEnsured) return;

    if (isReadOnlyHandle(db)) {
      this.tableEnsured = true;
      logger.debug('Dedicated-database DDL and first-access hooks left to the parent: this handle must not be written', {
        collection: this.collectionName,
        dbTarget: this.dbTarget,
        readonlyConnection: db.readonly === true,
      });
      return;
    }

    try {
      const ddlStatements = generateDDL(this.collectionName, this.schema);
      for (const sql of ddlStatements) {
        db.exec(sql);
      }
      this.onTableEnsured(db);
      this.tableEnsured = true;
    } catch (error) {
      logger.error(`Failed to ensure ${this.collectionName} table in ${DB_LABELS[this.dbTarget]} database`, {
        error: getErrorMessage(error),
      });
      throw error;
    }

    await this.afterTableReady(db);
  }

  /**
   * The raw connection with the table ensured, or a throw when the database
   * is degraded or not initialized. For writers that must not proceed
   * without it; readers with a sensible empty answer use {@link withRawDb}.
   */
  protected async ensureRawDb(): Promise<DatabaseType> {
    const db = this.acquireDb();
    await this.ensureTable(db);
    return db;
  }

  /**
   * Check that this repository's table is usable and has its schema's shape.
   * Runs the ensure with no fallback (so a failure surfaces here rather than
   * as an empty read later), then compares the table on disk against the
   * schema. Returns a description of the problem, or null when the table is
   * sound. Never throws.
   */
  async verifyStructure(): Promise<string | null> {
    let db: DatabaseType;
    try {
      db = this.acquireDb();
    } catch (error) {
      return `${DB_LABELS[this.dbTarget]} database unavailable: ${getErrorMessage(error)}`;
    }

    try {
      await this.ensureTable(db);
      const problem = await findTableShapeProblem(
        <R>(sql: string, params: unknown[]) => db.prepare(sql).all(...params) as R[],
        this.collectionName,
        this.schema,
      );
      logger.debug('Verified dedicated-database table structure', {
        collection: this.collectionName,
        dbTarget: this.dbTarget,
        ok: problem === null,
      });
      return problem;
    } catch (error) {
      return `${this.collectionName} in ${DB_LABELS[this.dbTarget]} database: ${getErrorMessage(error)}`;
    }
  }

  /**
   * The collection, routed to the dedicated database. Throws (through
   * `acquireDb`) while the database is degraded or uninitialized, which is
   * what lets every `safeQuery` fallback in a subclass kick in.
   */
  protected async getCollection(): Promise<DatabaseCollection<T>> {
    const db = await this.ensureRawDb();

    if (!this.columnKinds) {
      this.columnKinds = classifySchemaColumns(this.collectionName, this.schema);
    }
    const { jsonColumns, arrayColumns, booleanColumns } = this.columnKinds;

    return new SQLiteCollection<T>(
      db,
      this.collectionName,
      jsonColumns,
      arrayColumns,
      booleanColumns,
      this.blobColumns,
      this.compressedColumns,
    );
  }

  /**
   * Which of `ids` name a row of this table, or `null` when this repository's
   * database cannot be read. As on the base repository: a caller that prunes
   * rows for owners that are gone (`pruneEmbeddingStatus`, #624) must treat
   * `null` as "unknown" and delete nothing.
   */
  override async findExistingIds(ids: readonly string[]): Promise<Set<string> | null> {
    if (ids.length === 0) return new Set();
    return this.withRawDb<Set<string> | null>(
      null,
      (db) => {
        const found = new Set<string>();
        // Batches keep each statement small whatever the list's length.
        for (let i = 0; i < ids.length; i += 500) {
          const list = sqlInList(ids.slice(i, i + 500));
          const rows = db
            .prepare(`SELECT "id" FROM "${this.collectionName}" WHERE "id" IN ${list.sql}`)
            .all(...list.params) as { id: string }[];
          for (const row of rows) found.add(row.id);
        }
        logger.debug('Checked which ids exist', {
          collection: this.collectionName,
          dbTarget: this.dbTarget,
          asked: ids.length,
          found: found.size,
        });
        return found;
      },
      'Error finding existing ids',
      { idCount: ids.length },
    );
  }

  /**
   * Run raw SQL against the dedicated database.
   *
   * Ensures the table and runs `fn` inside `safeQuery`: a thrown error is
   * logged under `errorMessage` and answered with `fallback` (`'fallback'`
   * mode, the default) or thrown (`'rethrow'` mode, for a read whose own
   * caller must see the failure; `'write'` mode for a write, whose failure is
   * never renamed).
   *
   * A database that is degraded or not initialized goes the same way:
   * `fallback`, quietly, with a debug line; or a throw, logged, in the two
   * throwing modes and inside `withStrictRepositoryFailures`.
   */
  protected async withRawDb<R>(
    fallback: R,
    fn: (db: DatabaseType) => R | Promise<R>,
    errorMessage: string,
    context: Record<string, unknown> = {},
    mode: RawDbFailureMode = 'fallback',
  ): Promise<R> {
    let db: DatabaseType;
    try {
      db = this.acquireDb();
    } catch (error) {
      if (mode !== 'fallback' || strictRepositoryFailuresActive()) {
        const refuse = async (): Promise<never> => { throw error; };
        const refusedContext = { dbTarget: this.dbTarget, ...context, databaseUnavailable: true };
        return mode === 'write'
          ? this.safeWrite(refuse, errorMessage, refusedContext)
          : this.safeQuery(refuse, errorMessage, refusedContext);
      }
      logger.debug('Dedicated database unavailable; answering with the fallback', {
        collection: this.collectionName,
        dbTarget: this.dbTarget,
        error: getErrorMessage(error),
      });
      return fallback;
    }

    const operation = async (): Promise<R> => {
      await this.ensureTable(db);
      return fn(db);
    };

    if (mode === 'write') return this.safeWrite(operation, errorMessage, context);
    if (mode === 'rethrow') return this.safeQuery(operation, errorMessage, context);
    return this.safeQuery(operation, errorMessage, context, fallback);
  }
}
