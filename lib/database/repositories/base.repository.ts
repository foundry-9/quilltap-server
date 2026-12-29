/**
 * Abstract Base Repository
 *
 * Backend-agnostic base class for repositories that works with
 * SQLite through the database abstraction layer.
 */

import { z } from 'zod';
import { DatabaseCollection, TypedQueryFilter, QueryOptions, UpdateSpec, BaseEntity } from '../interfaces';
import { getDatabaseAsync, ensureCollection, rawQuery } from '../manager';
import { sqlInList } from '../backends/sqlite/in-list';
import { logger } from '@/lib/logger';
import { safeQuery as standaloneSafeQuery, safeWrite as standaloneSafeWrite } from './safe-query';
import { getErrorMessage } from '@/lib/error-utils';
import { isUniqueConstraintError } from '../sqlite-errors';
import { keepSound, namedColumns, parseMerged, parseStored } from './stored-row';
import type { EveryRow } from './every-row';
import type { Database as DatabaseType } from 'better-sqlite3';
import { requireMainDb } from './main-db';
import { selectSoundRows, type ColumnName, type SelectColumnsOptions, type SelectedRows } from './select-columns';
import { RepositoryReadError } from '../repository-errors';
import { loggedUnreadable } from '../log-unreadable';
import { readTable, whereSql, type TableReads, type Where } from '../table';
import type { TableDefinition } from '../tables/define-table';
import { createKeyedLock } from '@/lib/utils/keyed-lock';

// ============================================================================
// Types
// ============================================================================

/**
 * Options for creating entities with pre-specified values.
 * Used by sync to preserve original IDs and timestamps from remote instances.
 */
export interface CreateOptions {
  /** Pre-specified ID (for sync - use remote ID instead of generating new) */
  id?: string;
  /** Preserve original createdAt timestamp (for sync, batch extraction) */
  createdAt?: string;
  /** Preserve original updatedAt timestamp (for batch extraction when updatedAt should match createdAt) */
  updatedAt?: string;
}

/**
 * Which SQLite database a repository's rows live in. The main database is
 * the usual one; a repository on one of the dedicated databases extends
 * `AbstractDedicatedDbRepository` (`./dedicated-db.repository`). Its table's
 * definition says which. The background-job applier partitions a child's buffered writes by
 * this same set of targets (`lib/background-jobs/host/write-partition.ts`).
 */
export type RepositoryDbTarget = 'main' | 'mountIndex' | 'llmLogs';

/**
 * What {@link AbstractBaseRepository.upsertByKey} needs to bring the one row
 * a natural key names into being, or to bring it up to date.
 */
export interface UpsertByKeySpec<T extends BaseEntity> {
  /**
   * The table's unique key, column by column: the values that name the row.
   * A `null` matches a NULL column. Also what serializes concurrent upserts
   * of one row and what the log lines name.
   */
  key: Record<string, string | number | boolean | null>;
  /** The row to insert when none matches the key. */
  create: () => Omit<T, 'id' | 'createdAt' | 'updatedAt'>;
  /**
   * The patch for the row that matched, worked out from it. Omit, or return
   * null, to keep the row as found.
   */
  update?: (existing: T) => Partial<T> | null;
  /**
   * A strict reader to use instead of the equality filter `key` makes, for a
   * key whose columns compare in a way an equality filter cannot say (a NULL
   * and an empty string meaning the same thing). It must throw on a failed
   * read, never answer null for one.
   */
  find?: () => Promise<T | null>;
}

/** What {@link AbstractBaseRepository.upsertByKey} did. */
export interface UpsertByKeyResult<T> {
  /** The row as it now stands. */
  row: T;
  /** True when this call inserted it; false when it found (and maybe updated) one. */
  created: boolean;
}

/** How many rows {@link AbstractBaseRepository.readInBatches} reads in one statement. */
const ROWS_PER_BATCH = 200;

// ============================================================================
// Abstract Base Repository
// ============================================================================

/**
 * Abstract base repository providing common CRUD operations
 * that work with any database backend.
 */
export abstract class AbstractBaseRepository<T extends BaseEntity> {
  /** The database this repository's table lives in. */
  readonly dbTarget: RepositoryDbTarget;
  protected readonly table: TableDefinition;
  protected readonly collectionName: string;
  protected readonly schema: z.ZodType;
  private collectionInitialized = false;
  /** Built on first use by {@link upsertChain}. */
  private upsertChainRunner?: ReturnType<typeof createKeyedLock>;

  /**
   * @param table The table's definition (`lib/database/tables/`): its name, its
   *   database and how its columns are stored.
   * @param schema What a row is validated with, where the entity is wider than
   *   the stored row (a project or a group, most of whose fields are in its store).
   */
  constructor(table: TableDefinition, schema: z.ZodType = table.schema) {
    this.table = table;
    this.collectionName = table.name;
    this.dbTarget = table.database;
    this.schema = schema;
  }

  /**
   * What this repository's base finders do when a read fails: answer empty, or
   * throw. Each repository moves to `'throw'` once the callers of its finders
   * have been read (refactor-5-1-strict-reads.md §6.4).
   */
  protected readonly readFailure: 'throw' | 'fallback' = 'fallback';

  /**
   * Execute a read with standardized error handling (`./safe-query`).
   * Auto-injects `collection: this.collectionName` into the context.
   *
   * @overload Rethrow mode — no fallback argument; logs then throws.
   */
  protected async safeQuery<R>(
    operation: () => Promise<R>,
    errorMessage: string,
    context?: Record<string, unknown>
  ): Promise<R>;

  /**
   * @overload Fallback mode — returns `fallback` when the data could not be read.
   */
  protected async safeQuery<R>(
    operation: () => Promise<R>,
    errorMessage: string,
    context: Record<string, unknown>,
    fallback: R
  ): Promise<R>;

  /**
   * Implementation — delegates to standalone safeQuery with collection injected.
   */
  protected async safeQuery<R>(
    operation: () => Promise<R>,
    errorMessage: string,
    context: Record<string, unknown> = {},
    ...rest: [] | [R]
  ): Promise<R> {
    const enrichedContext = { collection: this.collectionName, ...context };
    if (rest.length > 0) {
      return standaloneSafeQuery(operation, errorMessage, enrichedContext, rest[0] as R);
    }
    return standaloneSafeQuery(operation, errorMessage, enrichedContext);
  }

  /**
   * Execute a write: a failure is logged and thrown as it is, so a constraint
   * keeps its code. There is no fallback.
   */
  protected async safeWrite<R>(
    operation: () => Promise<R>,
    errorMessage: string,
    context: Record<string, unknown> = {},
  ): Promise<R> {
    return standaloneSafeWrite(operation, errorMessage, { collection: this.collectionName, ...context });
  }

  /** A base finder's read: {@link readFailure} says whether `fallback` is used. */
  private async readQuery<R>(
    operation: () => Promise<R>,
    errorMessage: string,
    context: Record<string, unknown>,
    fallback: R,
  ): Promise<R> {
    return this.readFailure === 'throw'
      ? this.safeQuery(operation, errorMessage, context)
      : this.safeQuery(operation, errorMessage, context, fallback);
  }

  /**
   * Get the collection instance. A failure here is logged and named by the
   * read or the write that asked for it.
   */
  protected async getCollection(): Promise<DatabaseCollection<T>> {
    // Ensure collection exists on first access
    if (!this.collectionInitialized) {
      await ensureCollection(this.collectionName, this.schema);
      this.collectionInitialized = true;
    }

    const db = await getDatabaseAsync();
    return db.getCollection<T>(this.collectionName);
  }

  /** The connection this repository's table is on, with the table made. Throws when there is none. */
  protected async ensureRawDb(): Promise<DatabaseType> {
    await this.getCollection();
    return requireMainDb(this.collectionName);
  }

  /**
   * The table for reads that {@link selectColumns} does not make: a count, or
   * rows that are shown whether or not they validate. Throws, so it stands in a
   * `safeQuery`.
   */
  protected async tableReads(): Promise<TableReads<T>> {
    return readTable(this.table, await this.ensureRawDb()) as unknown as TableReads<T>;
  }

  /**
   * The entity `data` holds, or the schema's `ZodError`. Every row read and
   * every payload written passes here, through {@link validate} or
   * {@link validateStored}: override it to shape them all.
   */
  protected parseEntity(data: unknown): T {
    return this.schema.parse(data) as T;
  }

  /**
   * Validate a payload against the schema: a `ZodError` says what the caller
   * got wrong. A row that was read goes through {@link validateStored}.
   */
  protected validate(data: unknown): T {
    try {
      return this.parseEntity(data);
    } catch (error) {
      logger.error('Data validation failed', {
        collection: this.collectionName,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Validate a row as it is stored: one that does not fit throws an
   * `InvalidRowError` that names it (`./stored-row`).
   */
  protected validateStored(row: unknown): T {
    return parseStored(this.collectionName, row, (stored) => this.parseEntity(stored));
  }

  /**
   * The row an update would store: `patch` laid over the row as it was read
   * ({@link readForUpdate}), validated. It throws the `ZodError` when the patch
   * is at fault and an `InvalidRowError` when a field the patch does not name
   * is (`./stored-row`). A writer that does something else before its row write
   * (a store file, the removal of another row) asks this first.
   */
  protected mergeForUpdate(stored: T, patch: Partial<T>): T {
    const merged = {
      ...stored,
      ...patch,
      id: stored.id, // Preserve ID
      createdAt: stored.createdAt, // Preserve creation timestamp
      updatedAt: 'updatedAt' in patch ? (patch as Record<string, unknown>).updatedAt : this.updatesMoveDate ? this.getCurrentTimestamp() : stored.updatedAt,
    };
    return parseMerged(this.collectionName, { stored, patch, merged }, (row) => this.parseEntity(row));
  }

  /**
   * Whether an update that names no `updatedAt` writes the present time there.
   * A table whose date means something else says no, and the column is then
   * left out of the write.
   */
  protected readonly updatesMoveDate: boolean = true;

  /**
   * The columns an update writes: what the patch names, taken from the
   * validated row (`namedColumns` in `./stored-row`), and `updatedAt`.
   */
  protected namedColumns(validated: T, patch: Partial<T>): Record<string, unknown> {
    const columns = namedColumns(this.toPersistedRow(validated), patch);
    if (this.updatesMoveDate) columns.updatedAt = validated.updatedAt;
    return columns;
  }

  /**
   * The rows of a list as they were read: those that validate, and the ones
   * left out, told of in one warning (`./stored-row`).
   */
  protected keepSound(stored: readonly unknown[]): EveryRow<T> {
    return keepSound(this.collectionName, stored, (row) => this.parseEntity(row));
  }

  /**
   * Generate UUID v4
   */
  protected generateId(): string {
    return crypto.randomUUID();
  }

  /**
   * Get current ISO-8601 timestamp
   */
  protected getCurrentTimestamp(): string {
    return new Date().toISOString();
  }

  /**
   * Create a filter for a field that may be null.
   * When value is non-null, filters by exact match.
   * When value is null, matches records where the field is null or does not exist.
   */
  protected createNullableFilter<K extends string & keyof T>(field: K, value: string | null): TypedQueryFilter<T> {
    if (value !== null) {
      return { [field]: value } as TypedQueryFilter<T>;
    }
    return { $or: [{ [field]: null } as TypedQueryFilter<T>, { [field]: { $exists: false } } as TypedQueryFilter<T>] } as TypedQueryFilter<T>;
  }

  // ============================================================================
  // Public CRUD (default implementations — subclasses override when they need
  // extra behavior such as overlay application, a guard, or input shaping)
  // ============================================================================

  /**
   * Find entity by ID.
   *
   * Default: delegates straight to {@link _findById}. Subclasses override
   * when they need to apply an overlay, hydrate joins, or otherwise post-
   * process the row.
   */
  async findById(id: string): Promise<T | null> {
    return this._findById(id);
  }

  /**
   * Find all entities.
   *
   * Default: delegates straight to {@link _findAll}. Subclasses override
   * when they need filtering, sorting, or overlay application.
   */
  async findAll(): Promise<T[]> {
    return this._findAll();
  }

  /**
   * Every row of the table, and the ones that had to be left out, by id
   * (`./every-row`). For a caller that acts on what the table does not hold: a
   * list leaves a damaged row out, and that looks like a row that is gone.
   *
   * @throws RepositoryReadError
   */
  async readEvery(): Promise<EveryRow<T>> {
    return this.readEveryWhere({} as TypedQueryFilter<T>);
  }

  /**
   * Create a new entity.
   *
   * Default: delegates straight to {@link _create}, which already assigns the
   * id and timestamps, validates, inserts inside `safeQuery` and logs "Entity
   * created". Override only to add something of your own: input defaults, a
   * conflict check, a side effect. Never to wrap the helper in a second
   * `safeQuery` or a second log line, which logs every failure twice.
   */
  async create(
    data: Omit<T, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<T> {
    return this._create(data, options);
  }

  /**
   * Update an entity; null when no row has that id, and only then. A row that
   * could not be read, or that stays damaged under the patch, throws
   * ({@link _update}).
   *
   * Default: delegates straight to {@link _update} (inside `safeWrite`, with a
   * warning when the row is missing). Override only to add a guard or to
   * shape the patch; an override that needs the row reads it with
   * {@link readForUpdate}, never with a finder.
   */
  async update(id: string, data: Partial<T>): Promise<T | null> {
    const updated = await this._update(id, data);
    if (updated) {
      logger.debug('Entity updated', { collection: this.collectionName, id });
    }
    return updated;
  }

  /**
   * Delete an entity; false when no row has that id.
   *
   * Default: delegates straight to {@link _delete}, which already runs inside
   * `safeQuery` and logs "Entity deleted". Override only to add a guard, a
   * cleanup of dependent rows, or a non-throwing fallback.
   */
  async delete(id: string): Promise<boolean> {
    return this._delete(id);
  }

  // ============================================================================
  // Common Implementations
  // ============================================================================

  /**
   * Find entity by ID (default implementation)
   */
  protected async _findById(id: string): Promise<T | null> {
    return this.readQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.findOne({ id } as TypedQueryFilter<T>);

      if (!result) {
        return null;
      }

      return this.validateStored(result);
    }, 'Error finding entity by ID', { id }, null);
  }

  /**
   * The row as it is stored, **unvalidated**, for a write that lays a patch
   * over it ({@link mergeForUpdate}). Null means that there is no such row; a
   * read that fails throws. The type is a promise the row may not keep, so
   * decide nothing by a field before the merged row has been validated.
   *
   * A repository that stores a column in a form of its own decodes it here and
   * encodes it in {@link toPersistedRow}.
   *
   * @throws RepositoryReadError
   */
  protected async readForUpdate(id: string): Promise<T | null> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const stored = await collection.findOne({ id } as TypedQueryFilter<T>);
      logger.debug('Read a stored row for an update', { collection: this.collectionName, id, found: !!stored });
      return stored ?? null;
    }, 'Error reading the row to update', { id });
  }

  /**
   * {@link readForUpdate} for a write that works its patch out from what the
   * row holds (one more tag, one seat changed), which a damaged row cannot
   * tell it.
   *
   * @throws RepositoryReadError or InvalidRowError
   */
  protected async readValidForUpdate(id: string): Promise<T | null> {
    const stored = await this.readForUpdate(id);
    return stored ? this.validateStored(stored) : null;
  }

  /**
   * Find all entities (default implementation)
   */
  protected async _findAll(): Promise<T[]> {
    return this.readQuery(async () => {
      const collection = await this.getCollection();
      const results = await collection.find({});

      return this.keepSound(results).rows;
    }, 'Error finding all entities', {}, []);
  }

  /**
   * Find entities by filter
   */
  protected async findByFilter(filter: TypedQueryFilter<T>, options?: QueryOptions): Promise<T[]> {
    return this.readQuery(async () => {
      const collection = await this.getCollection();
      const results = await collection.find(filter, options);

      return this.keepSound(results).rows;
    }, 'Error finding entities by filter', {}, []);
  }

  /**
   * Find single entity by filter
   */
  protected async findOneByFilter(filter: TypedQueryFilter<T>): Promise<T | null> {
    return this.readQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.findOne(filter);

      if (!result) {
        return null;
      }

      return this.validateStored(result);
    }, 'Error finding entity by filter', {}, null);
  }

  /**
   * {@link findByFilter} without the fallback: a failed read throws instead of
   * returning `[]`. For a read whose caller decides what a failure means — a
   * dedupe that must not see "nothing queued" when the queue could not be
   * read, an upsert that must not insert when the lookup failed. Rows that
   * fail validation are still dropped, as in `findByFilter`.
   *
   * @throws whatever the underlying query threw
   */
  protected async findByFilterOrThrow(filter: TypedQueryFilter<T>, options?: QueryOptions): Promise<T[]> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const results = await collection.find(filter, options);
      const valid = this.keepSound(results).rows;
      logger.debug('Strict filter read', { collection: this.collectionName, found: valid.length, read: results.length });
      return valid;
    }, 'Error finding entities by filter (strict)');
  }

  /**
   * {@link readEvery} for a part of the table. A repository that decodes a
   * column in its finders decodes it here too.
   *
   * @throws RepositoryReadError
   */
  protected async readEveryWhere(filter: TypedQueryFilter<T>, options?: QueryOptions): Promise<EveryRow<T>> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const every = this.keepSound(await collection.find(filter, options));
      logger.debug('Read every row', { collection: this.collectionName, rows: every.rows.length, skipped: every.skipped.length });
      return every;
    }, 'Error reading every row');
  }

  /**
   * Rows holding only `columns`, decoded and validated for those columns alone.
   * What is not named is neither read nor decoded, so damage there does no harm.
   * A row that cannot be decoded or does not validate is left out with one
   * warning, as in a list, and handed to `onSkipped`. A name that is not a
   * column of the row is refused.
   *
   * A list method selects `lightColumns(table)` (`../heavy-columns`) and names a
   * heavy column it needs. Protected: a filter is a repository's, behind a method
   * whose name says what it finds. A column that a repository stores in a form
   * of its own comes back in that form.
   *
   * @throws RepositoryReadError
   */
  protected async selectColumns<K extends ColumnName<T>>(
    columns: readonly K[],
    where: Where<T>,
    options?: SelectColumnsOptions<T>,
  ): Promise<Pick<T, K>[]> {
    return this.safeQuery(async () => {
      const { rows, read } = selectSoundRows<T, K>(this.table, await this.ensureRawDb(), columns, where, options);
      logger.debug('Read named columns', { collection: this.collectionName, columns: columns.length, read, rows: rows.length });
      return rows;
    }, 'Error reading named columns');
  }

  /**
   * {@link selectColumns}, a page at a time and in id order: a source for
   * `forEachRow`. It pages by `id > last` (#204), so a row that is added or
   * removed meanwhile moves no page, and it knows that it is done by the number
   * of rows read, before any is left out. A page with no sound row is not
   * yielded. One warning for each page that had to leave rows out.
   *
   * @throws RepositoryReadError; a walk that could not be finished never looks finished
   */
  protected async *readInBatches<K extends ColumnName<T>>(
    columns: readonly K[],
    where: Where<T>,
    { batchSize = ROWS_PER_BATCH, onSkipped }: { batchSize?: number; onSkipped?: SelectColumnsOptions<T>['onSkipped'] } = {},
  ): AsyncGenerator<Pick<T, K>[], void, unknown> {
    if (!(batchSize > 0)) throw new Error('batchSize must be positive');
    const { $sql = [], ...rest } = where;
    let after: string | null = null;
    for (;;) {
      const from: string | null = after;
      const page: SelectedRows<Pick<T, K>> = await this.safeQuery(async () => {
        const beyond = from === null ? [] : [whereSql(`"${this.collectionName}"."id" > ?`, [from])];
        const conditions = [$sql, beyond].flat();
        const found = selectSoundRows<T, K>(
          this.table,
          await this.ensureRawDb(),
          columns,
          { ...rest, ...(conditions.length > 0 ? { $sql: conditions } : {}) } as Where<T>,
          { orderBy: { id: 'asc' } as SelectColumnsOptions<T>['orderBy'], limit: batchSize, onSkipped },
        );
        logger.debug('Read a batch of rows', { collection: this.collectionName, after: from, read: found.read, rows: found.rows.length });
        if (found.read === batchSize && (found.lastId === null || found.lastId === from)) {
          const cause = new Error('a full batch has no id to go on from');
          throw loggedUnreadable(
            new RepositoryReadError(this.collectionName, 'Error reading a batch of rows', { cause }),
            'A walk over a table cannot go on',
            { collection: this.collectionName, after: from, read: found.read, why: cause.message },
          );
        }
        return found;
      }, 'Error reading a batch of rows', { after: from, batchSize });
      if (page.rows.length > 0) yield page.rows;
      if (page.read < batchSize) return;
      after = page.lastId;
    }
  }

  /**
   * {@link _findAll} without the fallback: every row, or a throw when the read
   * fails. For an enumeration whose caller must not mistake "the table could
   * not be read" for "the table is empty" (Search & Replace, which would
   * otherwise report "0 changed" over records it never saw). Rows that fail
   * validation are still dropped, as in `_findAll`.
   *
   * @throws whatever the underlying query threw
   */
  protected async _findAllOrThrow(): Promise<T[]> {
    return this.findByFilterOrThrow({} as TypedQueryFilter<T>);
  }

  /**
   * {@link findOneByFilter} without the fallback: null only when no row
   * matches; a failed read (or a row that fails validation) throws.
   *
   * @throws RepositoryReadError or InvalidRowError
   */
  protected async findOneByFilterOrThrow(filter: TypedQueryFilter<T>): Promise<T | null> {
    return this.safeQuery(async () => {
      const collection = await this.getCollection();
      const result = await collection.findOne(filter);
      logger.debug('Strict single-row filter read', { collection: this.collectionName, found: result !== null });
      return result ? this.validateStored(result) : null;
    }, 'Error finding entity by filter (strict)');
  }

  /**
   * Find-then-create (or find-then-update) the one row a natural key names —
   * **the shared body of every upsert on a table with a unique key.** A
   * hand-rolled `findOne…` → `create` has the same two holes every time
   * (#207, #414):
   *
   *   - **The read fails soft.** The ordinary finders answer null when the
   *     read itself fails, which reads as "no row" and inserts a second one.
   *     The read here is strict: a failure throws.
   *   - **The read and the insert are not atomic.** Two callers upserting one
   *     key can both read "no row". Upserts of one key run one after another
   *     in this process, and the table's unique index is the backstop for
   *     anything outside that: the loser of a race takes the constraint
   *     violation, re-reads the winning row and updates that instead.
   *
   * `update` and `create` go through this repository's own `update` /
   * `create`, so an override's guard or default still applies. An `update`
   * that finds the row gone (deleted between the read and the write) throws.
   * Not wrapped in a `safeQuery` of its own: the strict read, `create` and
   * `update` each log their own failure, and a caller wrapping this one in a
   * second `safeQuery` would log every failure twice.
   *
   * @throws a failed read, a failed write, or a constraint violation with no
   *   winning row to resolve to
   */
  protected async upsertByKey(spec: UpsertByKeySpec<T>): Promise<UpsertByKeyResult<T>> {
    const context = { collection: this.collectionName, ...spec.key };
    const find = spec.find ?? (() => this.findOneByFilterOrThrow(spec.key as TypedQueryFilter<T>));
    const chainKey = Object.entries(spec.key)
      .map(([field, value]) => `${field}=${value === null ? '\u0000' : String(value)}`)
      .join('\u0001');

    return this.upsertChain()(chainKey, async () => {
      const existing = await find();
      if (existing) {
        logger.debug('Upsert by key found the row', { ...context, id: existing.id });
        return { row: await this.applyUpsertPatch(existing, spec), created: false };
      }

      try {
        const row = await this.create(spec.create());
        logger.debug('Upsert by key created the row', { ...context, id: row.id });
        return { row, created: true };
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        // Another writer committed this key between our read and our insert.
        // Its row is committed and visible, so resolve to it.
        const winner = await find();
        if (!winner) throw error;
        logger.debug('Upsert by key lost a race; resolved to the winning row', { ...context, id: winner.id });
        return { row: await this.applyUpsertPatch(winner, spec), created: false };
      }
    });
  }

  /** The row `upsertByKey` found, with the caller's patch applied (if any). */
  private async applyUpsertPatch(existing: T, spec: UpsertByKeySpec<T>): Promise<T> {
    const patch = spec.update?.(existing) ?? null;
    if (!patch) return existing;
    const updated = await this.update(existing.id, patch);
    if (!updated) {
      logger.warn('Upsert by key found a row that was gone before it could be updated', {
        collection: this.collectionName,
        id: existing.id,
      });
      throw new Error(`${this.collectionName}: row ${existing.id} was gone before the upsert could update it`);
    }
    return updated;
  }

  /**
   * The per-key serializer for this table's upserts: one family per
   * collection, shared across every copy of the module (the map is a process
   * singleton).
   */
  private upsertChain() {
    this.upsertChainRunner ??= createKeyedLock(`upsert-by-key.${this.collectionName}`);
    return this.upsertChainRunner;
  }

  /**
   * Message safeQuery logs when `_create` fails; subclasses that persist a
   * narrower row name their entity here.
   */
  protected createErrorMessage(): string {
    return 'Error creating entity';
  }

  /** The same for `_update`. */
  protected updateErrorMessage(): string {
    return 'Error updating entity';
  }

  /**
   * Row transform applied to the validated entity just before it is written,
   * by `_create` and `_update`. Subclasses whose table has fewer columns than
   * the schema (vault- or store-resident fields) strip those keys here, and
   * one that stores a column in a form of its own encodes it; both still
   * return the full validated entity.
   */
  protected toPersistedRow(validated: T): T {
    return validated;
  }

  /**
   * Create entity (default implementation)
   */
  protected async _create(
    data: Omit<T, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<T> {
    return this.safeWrite(async () => {
      const id = options?.id || this.generateId();
      const now = this.getCurrentTimestamp();
      const createdAt = options?.createdAt || now;

      const updatedAt = options?.updatedAt || now;

      const entityInput = {
        ...data,
        id,
        createdAt,
        updatedAt,
      };

      const validated = this.validate(entityInput);
      const collection = await this.getCollection();
      await collection.insertOne(this.toPersistedRow(validated));

      logger.info('Entity created', {
        collection: this.collectionName,
        id,
      });

      return validated;
    }, this.createErrorMessage());
  }

  /**
   * Update entity (default implementation). The stored row is read
   * unvalidated, and the merged row must be valid: a patch that repairs a
   * damaged field lands, and any other patch to a damaged row throws and
   * writes nothing. Null only when there is no such row.
   *
   * Only the columns the patch names are written ({@link namedColumns}), so
   * what another writer stored since the read stands. The answer is the whole
   * validated row, whose other fields are as they were read.
   *
   * @param known The row, when the caller has just read it with {@link readForUpdate}
   * @throws RepositoryReadError, InvalidRowError, or the schema's `ZodError`
   *   for the patch
   */
  protected async _update(id: string, data: Partial<T>, known?: T): Promise<T | null> {
    return this.safeWrite(async () => {
      const existing = known ?? await this.readForUpdate(id);
      if (!existing) {
        logger.warn('Entity not found for update', {
          collection: this.collectionName,
          id,
        });
        return null;
      }

      const validated = this.mergeForUpdate(existing, data);
      const columns = this.namedColumns(validated, data);
      const names = Object.keys(columns);
      logger.debug('Writing the named columns of a row', { collection: this.collectionName, id, columns: names });
      if (names.length > 0) {
        const collection = await this.getCollection();
        await collection.updateOne({ id } as TypedQueryFilter<T>, { $set: columns } as UpdateSpec<T>);
      }
      return validated;
    }, this.updateErrorMessage(), { id });
  }

  /**
   * Delete entity (default implementation)
   */
  protected async _delete(id: string): Promise<boolean> {
    return this.safeWrite(async () => {
      const collection = await this.getCollection();
      const result = await collection.deleteOne({ id } as TypedQueryFilter<T>);

      if (result.deletedCount === 0) {
        logger.warn('Entity not found for deletion', {
          collection: this.collectionName,
          id,
        });
        return false;
      }

      logger.info('Entity deleted', {
        collection: this.collectionName,
        id,
      });

      return true;
    }, 'Error deleting entity', { id });
  }

  /**
   * Count entities matching a filter
   *
   * Returns 0 when the query fails, so a caller cannot distinguish "no rows"
   * from "the database was unreachable". Use {@link countOrThrow} when that
   * difference matters.
   */
  async count(filter?: TypedQueryFilter<T>): Promise<number> {
    return this.readQuery(
      async () => {
        const collection = await this.getCollection();
        return collection.countDocuments(filter);
      },
      'Error counting entities',
      {},
      0,
    );
  }

  /**
   * Count entities matching a filter, throwing if the query fails
   *
   * The emptiness probe for callers that take a destructive branch on "the
   * table is empty" — seeding being the motivating case. `count()` and the
   * `find*` family all collapse an infrastructure failure into `0`/`[]`, which
   * makes a locked or unopenable database indistinguishable from a virgin one.
   * Counting also runs beneath row validation and any document-store overlay,
   * so a row that fails to hydrate still registers as present.
   *
   * @throws whatever the underlying query threw
   */
  async countOrThrow(filter?: TypedQueryFilter<T>): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return collection.countDocuments(filter);
      },
      'Error counting entities (strict)',
      {},
    );
  }

  /**
   * Check if an entity exists
   */
  async exists(id: string): Promise<boolean> {
    return this.readQuery(
      async () => {
        const collection = await this.getCollection();
        return collection.exists({ id } as TypedQueryFilter<T>);
      },
      'Error checking entity existence',
      { id },
      false,
    );
  }

  /**
   * Which of `ids` name a row of this table, or `null` when the table cannot
   * be read. A caller that removes rows whose owner is gone
   * (`pruneEmbeddingStatus`, #624, #699) must treat `null` as "unknown" and
   * delete nothing: an empty set would read as "every row is gone".
   *
   * Reads only the id column, beneath row validation and any document-store
   * overlay, so a row that fails to hydrate still counts as present.
   * Main-database tables; a dedicated-database repository overrides this.
   */
  async findExistingIds(ids: readonly string[]): Promise<Set<string> | null> {
    if (ids.length === 0) return new Set();
    try {
      const found = new Set<string>();
      // Batches keep each statement small whatever the list's length.
      for (let i = 0; i < ids.length; i += 500) {
        const list = sqlInList(ids.slice(i, i + 500));
        const rows = await rawQuery<Array<{ id: string }>>(
          `SELECT "id" FROM "${this.collectionName}" WHERE "id" IN ${list.sql}`,
          list.params,
        );
        for (const row of rows) found.add(row.id);
      }
      logger.debug('Checked which ids exist', {
        collection: this.collectionName,
        asked: ids.length,
        found: found.size,
      });
      return found;
    } catch (error) {
      logger.warn('Could not check which ids exist; answering unknown', {
        collection: this.collectionName,
        idCount: ids.length,
        error: getErrorMessage(error),
      });
      return null;
    }
  }

  /**
   * Delete multiple entities matching a filter
   */
  protected async deleteMany(filter: TypedQueryFilter<T>): Promise<number> {
    return this.safeWrite(async () => {
      const collection = await this.getCollection();
      const result = await collection.deleteMany(filter);

      logger.info('Entities deleted', {
        collection: this.collectionName,
        count: result.deletedCount,
      });

      return result.deletedCount;
    }, 'Error deleting entities');
  }

  /**
   * Update multiple entities matching a filter
   */
  protected async updateMany(filter: TypedQueryFilter<T>, update: Partial<T>): Promise<number> {
    return this.safeWrite(async () => {
      const collection = await this.getCollection();
      const result = await collection.updateMany(
        filter,
        {
          $set: {
            ...update,
            updatedAt: this.getCurrentTimestamp(),
          },
        } as UpdateSpec<T>
      );
      return result.modifiedCount;
    }, 'Error updating entities');
  }
}

// ============================================================================
// Taggable Base Repository
// ============================================================================

import { TaggableEntity } from '../interfaces';

/**
 * Base repository for taggable entities (chats, files and the three profile
 * kinds).
 */
export abstract class TaggableBaseRepository<T extends TaggableEntity> extends AbstractBaseRepository<T> {
  /**
   * Every row, or a throw when the read fails: the strict enumerator, for a
   * caller that must not mistake "could not be read" for "none" (Search &
   * Replace). Rows that fail validation are dropped, as in `findAll`.
   *
   * @throws whatever the underlying query threw
   */
  async findAllOrThrow(): Promise<T[]> {
    const rows = await this._findAllOrThrow();
    logger.debug('Read every row (strict)', { collection: this.collectionName, found: rows.length });
    return rows;
  }

  /**
   * Find entities by multiple IDs
   */
  async findByIds(ids: string[]): Promise<T[]> {
    if (ids.length === 0) {
      return [];
    }

    return this.findByFilter({ id: { $in: ids } } as TypedQueryFilter<T>);
  }

  /**
   * Find entities by tag ID
   */
  async findByTag(tagId: string): Promise<T[]> {
    return this.findByFilter({ tags: { $in: [tagId] } } as TypedQueryFilter<T>);
  }

  /**
   * Add a tag to an entity
   */
  async addTag(entityId: string, tagId: string): Promise<T | null> {
    return this.safeWrite(async () => {
      const entity = await this.readValidForUpdate(entityId);
      if (!entity) {
        logger.warn('Entity not found for tag addition', {
          collection: this.collectionName,
          entityId,
        });
        return null;
      }

      if (!entity.tags.includes(tagId)) {
        entity.tags.push(tagId);
        return await this.update(entityId, { tags: entity.tags } as Partial<T>);
      }
      return entity;
    }, 'Error adding tag to entity', { entityId, tagId });
  }

  /**
   * Remove a tag from an entity
   */
  async removeTag(entityId: string, tagId: string): Promise<T | null> {
    return this.safeWrite(async () => {
      const entity = await this.readValidForUpdate(entityId);
      if (!entity) {
        logger.warn('Entity not found for tag removal', {
          collection: this.collectionName,
          entityId,
        });
        return null;
      }

      const beforeCount = entity.tags.length;
      entity.tags = entity.tags.filter((id) => id !== tagId);
      const afterCount = entity.tags.length;

      if (beforeCount !== afterCount) {
        return await this.update(entityId, { tags: entity.tags } as Partial<T>);
      }
      return entity;
    }, 'Error removing tag from entity', { entityId, tagId });
  }
}
