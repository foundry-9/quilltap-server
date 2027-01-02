/**
 * Abstract Store-Backed Repository
 *
 * The one base for repositories whose substantive content lives in the
 * entity's official document store rather than in DB columns — projects,
 * groups and characters. It is the chokepoint that hides that split:
 *
 *   - Every read overlays the store (`applyOverlay[One]`) so callers see the
 *     fully-hydrated entity; the `*Raw` readers return the slim row.
 *   - Every write routes store-resident fields to the store (`applyWriteOverlay`)
 *     and writes only the row's columns.
 *   - `create()` provisions and populates the official store before returning,
 *     so a freshly-created entity is never storeless.
 *
 * Subclasses supply a {@link StoreOverlayBinding} (the entity's overlay engine,
 * provisioner and labels) and may override the hooks: {@link prepareCreateData}
 * (create-time defaults), {@link cleanWrite} (clean a field on every create and
 * update — a group's or project's glyph SVG), {@link guardUpdate} (refuse a write — a character's
 * archive tombstone), and {@link afterCreate} / {@link afterRename} /
 * {@link afterDelete} (a character's store-name reconcile). The pointer column
 * is {@link pointerField}: `officialMountPointId` for projects and groups,
 * `characterDocumentMountPointId` for characters.
 *
 * `TRow` is what the table holds and the schema validates; `TEntity` is the
 * hydrated entity. Projects and groups validate rows with their full schema
 * (the managed fields are stripped by {@link toPersistedRow}), so for them the
 * two are one type; characters validate with `CharacterRowSchema`, so a raw
 * read is honestly typed `CharacterRow`.
 */

import { BaseEntity, TypedQueryFilter, UpdateSpec } from '../interfaces';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import type { EveryRow, SkippedRow } from './every-row';
import type { UnreadableError } from '../repository-errors';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { rawQuery } from '../manager';
import { sqlInList } from '../backends/sqlite/in-list';

/** The minimal row shape a store-backed repository operates on. */
export type StoreBackedEntity = BaseEntity & { name: string };

/** The column holding the entity's official-store pointer. */
export type StorePointerField = 'officialMountPointId' | 'characterDocumentMountPointId';

/** Who points at a store, as the columns have it: nothing here has been validated. */
export interface StoreHolderRow {
  id: string;
  name: unknown;
  mountPointId: string;
  archivedAt: unknown;
}

/** Told of each row a list leaves out because its store cannot be used. */
export type OnRowDropped = (id: string, error: UnreadableError) => void;

/**
 * The store-overlay wiring a concrete store-backed repository provides: the
 * overlay operations, the store-managed field set stripped from the row, the
 * provisioning entry point, and the labels used in log lines.
 */
export interface StoreOverlayBinding<TRow, TEntity = TRow> {
  /** Store-resident field names stripped from the slim DB row. */
  readonly managedFields: Iterable<PropertyKey>;
  /** Capitalized singular label for human log lines, e.g. `'Project'`. */
  readonly entityLabel: string;
  /** Log-field key for the entity id, e.g. `'projectId'`. */
  readonly idLogKey: string;
  /** Hydrate a list. A row whose store cannot be used is left out, logged, and handed to `onDropped`. */
  applyOverlay(rows: TRow[], onDropped?: OnRowDropped): Promise<TEntity[]>;
  applyOverlayOne(row: TRow | null): Promise<TEntity | null>;
  /**
   * Route the store fields to the store, all of them or none; return what the row
   * should receive. With `checkOnly`, ask all that the write asks and write nothing.
   */
  applyWriteOverlay(id: string, patch: Partial<TEntity>, existing?: TRow | null, opts?: { checkOnly?: boolean }): Promise<Partial<TRow>>;
  /** Project an in-memory entity into its (fresh) store. */
  writeManagedFields(mountPointId: string, entity: TEntity): Promise<void>;
  /**
   * Provision (or find) the entity's official store and record the pointer.
   * `onMade` is told of a store this call makes as soon as it is there, and
   * never of one that it found or adopted.
   */
  ensureOfficialStore(entity: TEntity, onMade?: (store: MadeStore) => void): Promise<{ mountPointId: string } | null>;
  /** Remove a store that `onMade` told of, when its entity could not be made. */
  discardMadeStore(mountPointId: string): Promise<void>;
  /** The full entity from a create payload plus the written row (defaults filled). */
  toEntity?(createPayload: Record<string, unknown>, row: TRow): TEntity;
}

/** A store that a create has just made for its entity. */
export interface MadeStore {
  id: string;
  name: string;
}

/**
 * A create that failed (`cause`) and could not take back all it had written.
 * The message says what the cause says and names what is still here. A create
 * that took everything back throws the cause itself.
 */
export class CreateNotUndoneError extends Error {
  constructor(
    cause: unknown,
    /** The entity, when its row is still here: what it is called, as a person knows it. */
    readonly entity: string | null,
    /** The store that was made for it, when that is still here and the row does not point at it. */
    readonly store: MadeStore | null,
  ) {
    const left = [entity, store && `the document store "${store.name}"`].filter(Boolean).join(' and ');
    super(`${getErrorMessage(cause).replace(/[.\s]+$/, '')}. What had been made could not all be removed. Still here: ${left}.`, { cause });
    this.name = 'CreateNotUndoneError';
  }
}

export abstract class AbstractStoreBackedRepository<
  TRow extends StoreBackedEntity,
  TEntity extends TRow = TRow,
> extends AbstractBaseRepository<TRow> {
  /** The entity's store-overlay wiring. Supplied by the concrete subclass. */
  protected abstract readonly store: StoreOverlayBinding<TRow, TEntity>;

  /** The column holding the store pointer. */
  protected readonly pointerField: StorePointerField = 'officialMountPointId';

  /** The column that says since when a row is archived, for a kind of owner that can be. */
  protected readonly archivedField: 'archivedAt' | null = null;

  // ==========================================================================
  // HOOKS
  // ==========================================================================

  /** Create-time default seeding, before the row is written. */
  protected prepareCreateData(
    data: Omit<TEntity, 'id' | 'createdAt' | 'updatedAt'>,
  ): Omit<TEntity, 'id' | 'createdAt' | 'updatedAt'> {
    return data;
  }

  /**
   * Clean a create payload or update patch before anything is written (a
   * glyph SVG through its sanitiser); may throw to refuse. `id` is null on
   * create. Default: unchanged.
   */
  protected cleanWrite<T extends Partial<TEntity>>(data: T, _id: string | null): T {
    return data;
  }

  /** Refuse an update before anything is written (throw). Default: allow. */
  protected guardUpdate(_existing: TRow | null, _patch: Partial<TEntity>): void {}

  /** After a create has provisioned and populated the store. */
  protected async afterCreate(_entity: TEntity): Promise<void> {}

  /** After an update changed the entity's name. */
  protected async afterRename(_id: string): Promise<void> {}

  /** After the row was deleted. */
  protected async afterDelete(_id: string): Promise<void> {}

  // ==========================================================================
  // READS
  // ==========================================================================

  /**
   * Find by ID, hydrated from the document store. Throws the entity's
   * unavailability error if the store is missing/unreadable — the caller asked
   * for this specific entity, so fail loudly.
   */
  async findById(id: string): Promise<TEntity | null> {
    return this.store.applyOverlayOne(await this._findById(id));
  }

  /**
   * The slim row by ID, **without the store**. The right read when the caller
   * needs only the row: existence and ownership, the store pointer, a DB-only
   * flag, a hot path that must survive an unreadable store, and bootstrap /
   * restore / backfill code that runs before a store can be read.
   */
  async findByIdRaw(id: string): Promise<TRow | null> {
    return this._findById(id);
  }

  /**
   * Find all, each hydrated from its document store. A row whose store is
   * unavailable is logged at `error` and dropped so one bad row can't take down
   * the whole list.
   */
  async findAll(): Promise<TEntity[]> {
    return this.store.applyOverlay(await this._findAll());
  }

  /** Every slim row, **without the store**. See {@link findByIdRaw}. */
  async findAllRaw(): Promise<TRow[]> {
    return this._findAll();
  }

  /**
   * Every slim row, **without the store**, and the ones that do not validate.
   *
   * @throws RepositoryReadError
   */
  async readEveryRaw(): Promise<EveryRow<TRow>> {
    return this.readEveryWhere({} as TypedQueryFilter<TRow>);
  }

  /**
   * Every row, hydrated from its document store. A row that does not validate
   * and one whose store cannot be used are both in `skipped`, each with its
   * reason.
   *
   * @throws RepositoryReadError
   */
  override async readEvery(): Promise<EveryRow<TEntity>> {
    const raw = await this.readEveryRaw();
    const dropped: SkippedRow[] = [];
    const rows = await this.store.applyOverlay(raw.rows, (id, error) => {
      // The code and not the message, which may quote what is in the file. The log has the reason.
      dropped.push({ id, reason: 'store-unreadable', issues: [error.code] });
    });
    logger.debug('Read every row with its store', {
      collection: this.collectionName, rows: rows.length, invalid: raw.skipped.length, storeUnreadable: dropped.length,
    });
    return { rows, skipped: [...raw.skipped, ...dropped] };
  }

  /**
   * {@link findAllRaw} without the fallback: a failed read throws instead of
   * answering `[]`, so an enumeration that must not miss a row (Search &
   * Replace over projects and groups) cannot mistake it for an empty table.
   *
   * @throws whatever the underlying query threw
   */
  async findAllRawOrThrow(): Promise<TRow[]> {
    return this._findAllOrThrow();
  }

  /**
   * The row whose official store is `mountPointId`, **without the store**.
   * For a label, a list or a scenario's location (`classifyMount`); what goes by
   * the owner asks `holdersOfStore` (`lib/mount-index/store-holders.ts`).
   */
  async findByStorePointerRaw(mountPointId: string): Promise<TRow | null> {
    return this.findOneByFilter({ [this.pointerField]: mountPointId } as unknown as TypedQueryFilter<TRow>);
  }

  /**
   * The id of every official store there is, read from the pointer column
   * alone: for a caller that has a list of stores and asks which are owned.
   *
   * @throws RepositoryReadError
   */
  async findStorePointers(): Promise<string[]> {
    return this.safeQuery(async () => {
      await this.getCollection();
      const rows = await rawQuery<Array<{ mountPointId: string }>>(
        `SELECT "${this.pointerField}" AS mountPointId FROM "${this.collectionName}" WHERE "${this.pointerField}" IS NOT NULL`,
      );
      logger.debug('Read the official store pointers', { table: this.collectionName, stores: rows.length });
      return rows.map((row) => row.mountPointId);
    }, 'Error reading the official store pointers');
  }

  /**
   * Which rows point at any of these stores, read from the columns alone: one
   * whose row does not validate has its store like any other. The oldest first,
   * so that the order does not hang on how the rows lie. Asked through
   * `holdersOfStores` (`lib/mount-index/store-holders.ts`).
   *
   * @throws RepositoryReadError
   */
  async findHoldersOfStores(mountPointIds: readonly string[]): Promise<StoreHolderRow[]> {
    if (mountPointIds.length === 0) return [];
    return this.safeQuery(async () => {
      await this.getCollection();
      const list = sqlInList([...new Set(mountPointIds)]);
      const archivedAt = this.archivedField ? `"${this.archivedField}"` : 'NULL';
      const rows = await rawQuery<StoreHolderRow[]>(
        `SELECT "id", "name", "${this.pointerField}" AS mountPointId, ${archivedAt} AS archivedAt FROM "${this.collectionName}" WHERE "${this.pointerField}" IN ${list.sql} ORDER BY "createdAt", "id"`,
        list.params,
      );
      logger.debug('Read whose official stores these are', { table: this.collectionName, stores: mountPointIds.length, holders: rows.length });
      return rows;
    }, 'Error reading whose official stores these are', { stores: mountPointIds.length });
  }

  /**
   * The rows that have no usable store: those with no pointer, and those whose
   * pointer names none of `existingStoreIds` (every store there is, damaged ones
   * too). Read from the columns alone, like {@link findHoldersOfStores}.
   *
   * @throws RepositoryReadError
   */
  async findOwnersWithoutStore(existingStoreIds: readonly string[]): Promise<Array<{ id: string; name: string }>> {
    return this.safeQuery(async () => {
      await this.getCollection();
      const list = existingStoreIds.length > 0 ? sqlInList(existingStoreIds) : null;
      const rows = await rawQuery<Array<{ id: string; name: string }>>(
        `SELECT "id", "name" FROM "${this.collectionName}"${list ? ` WHERE "${this.pointerField}" IS NULL OR "${this.pointerField}" NOT IN ${list.sql}` : ''}`,
        list?.params ?? [],
      );
      logger.debug('Read who has no usable official store', { table: this.collectionName, stores: existingStoreIds.length, owners: rows.length });
      return rows;
    }, 'Error reading who has no usable official store');
  }

  /** Find by IDs, each hydrated from its document store. */
  async findByIds(ids: string[]): Promise<TEntity[]> {
    if (ids.length === 0) return [];
    return this.hydrate(await this.findByFilter({ id: { $in: ids } } as TypedQueryFilter<TRow>));
  }

  /** Hydrate rows a subclass query found (the batched overlay). */
  protected hydrate(rows: TRow[]): Promise<TEntity[]> {
    return this.store.applyOverlay(rows);
  }

  // ==========================================================================
  // CREATE / UPDATE / DELETE
  // ==========================================================================

  /**
   * Create an entity, provision its official document store, and populate the
   * store files from the create payload before returning. Fails hard if the
   * store cannot be provisioned — a storeless entity would throw on every read.
   * The row is taken out again then, and so is a store that was made for it;
   * one that was here before and was adopted stays.
   *
   * @throws CreateNotUndoneError when one of the two could not be removed
   *
   * Any pointer in `data` is dropped: a fresh entity always gets a fresh store
   * (a restore re-binding to the archive's store uses {@link createBoundToStore}).
   */
  async create(
    data: Omit<TEntity, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions,
  ): Promise<TEntity> {
    const label = this.store.entityLabel;
    const lower = label.toLowerCase();
    data = this.cleanWrite(data as Partial<TEntity>, options?.id ?? null) as typeof data;
    return this.safeWrite(
      async () => {
        const entityData = {
          ...this.prepareCreateData(data),
          [this.pointerField]: null,
        } as Record<string, unknown>;

        // The whole entity is checked before the row is written: the row's own
        // schema knows none of the store's fields, so a payload refused after
        // the insert left a hollow row behind. (Without `toEntity` the two
        // schemas are one, and `_create` checks it before it writes.)
        if (this.store.toEntity) this.assertPayloadMakesEntity(entityData, options);

        // _create validates and writes only the row; the store content stays
        // in memory for the provisioning below.
        const row = await this._create(entityData as Omit<TRow, 'id' | 'createdAt' | 'updatedAt'>, options);
        const entity = this.store.toEntity ? this.store.toEntity(entityData, row) : (row as TEntity);

        // A row whose store never got its content is a hollow entity that
        // every later check counts as present (first-startup seeding saw two
        // and never ran again). Take the row back out before rethrowing, and
        // the store too when it was made here: each further try would add one.
        let mountPointId: string;
        let made: MadeStore | null = null;
        try {
          mountPointId = await this.provisionOfficialStore(entity, (store) => { made = store; });
        } catch (provisionError) {
          throw await this.undoCreate(row, made, provisionError);
        }
        await this.afterCreate(entity);

        logger.info(`${label} created`, {
          [this.store.idLogKey]: row.id,
          name: row.name,
          mountPointId,
        });

        // Reload through the overlay so the returned entity reflects the
        // store-backed state, including the freshly-set pointer.
        const final = await this.findById(row.id);
        if (!final) {
          throw new Error(`${label} ${row.id} disappeared immediately after creation`);
        }
        return final;
      },
      `Error creating ${lower}`,
      { name: data.name },
    );
  }

  /**
   * Take back a create whose store could not be provisioned: the row, then the
   * store that was `made` for it. While a row that cannot be removed points at
   * the store, or that cannot be told, the store stays with it.
   *
   * @returns the error to throw: `cause`, or one that names what is still here
   */
  private async undoCreate(row: TRow, made: MadeStore | null, cause: unknown): Promise<unknown> {
    const label = this.store.entityLabel;
    const context = { [this.store.idLogKey]: row.id, name: row.name, mountPointId: made?.id ?? null };
    logger.warn(`${label} store provisioning failed; removing what was made`, { ...context, error: getErrorMessage(cause) });

    const attempt = async (step: string, work: () => Promise<unknown>): Promise<boolean> => {
      try {
        await work();
        return true;
      } catch (error) {
        logger.error(`After a failed ${label.toLowerCase()} create: could not ${step}`, { ...context, error: getErrorMessage(error) });
        return false;
      }
    };

    const rowGone = await attempt('remove the row', () => this._delete(row.id));
    let storeIsTheRows = false;
    if (!rowGone) {
      const told = await attempt('tell whose the store is, so it stays', async () => {
        const stored = (await this.readForUpdate(row.id)) as Record<string, unknown> | null;
        storeIsTheRows = made !== null && stored?.[this.pointerField] === made.id;
      });
      storeIsTheRows ||= !told;
    }
    const storeSettled = !made || storeIsTheRows
      || (await attempt('remove the store', () => this.store.discardMadeStore(made.id)));
    const entityLeft = rowGone ? null : `the ${label.toLowerCase()} "${row.name}"`;
    const storeLeft = storeSettled ? null : made;
    return entityLeft || storeLeft ? new CreateNotUndoneError(cause, entityLeft, storeLeft) : cause;
  }

  /**
   * Throw what {@link create} would throw for a payload its schema refuses,
   * having written nothing. A caller that must clear an existing row before
   * creating (an overwriting import) asks this first.
   */
  assertCreatable(data: Omit<TEntity, 'id' | 'createdAt' | 'updatedAt'>, options?: CreateOptions): void {
    const cleaned = this.cleanWrite(data as Partial<TEntity>, options?.id ?? null) as typeof data;
    this.assertPayloadMakesEntity(
      { ...this.prepareCreateData(cleaned), [this.pointerField]: null } as Record<string, unknown>,
      options,
    );
  }

  /** Build the row and the full entity in memory; throws when either schema refuses the payload. */
  private assertPayloadMakesEntity(payload: Record<string, unknown>, options?: CreateOptions): void {
    const now = this.getCurrentTimestamp();
    try {
      const row = this.validate({
        ...payload,
        id: options?.id || this.generateId(),
        createdAt: options?.createdAt || now,
        updatedAt: options?.updatedAt || now,
      });
      this.store.toEntity?.(payload, row);
    } catch (error) {
      logger.debug(`${this.store.entityLabel} payload refused before anything was written`, {
        name: payload.name,
        error: getErrorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Provision the entity's official store and write its store-resident fields
   * from `entity` (the in-memory payload, not a re-read). `ensureOfficialStore`
   * records the pointer on the row. Fails hard rather than leave the entity
   * storeless, which would throw on every read. Returns the store's id.
   */
  async provisionOfficialStore(entity: TEntity, onMade?: (store: MadeStore) => void): Promise<string> {
    const lower = this.store.entityLabel.toLowerCase();
    const ensured = await this.store.ensureOfficialStore(entity, onMade);
    if (!ensured) {
      throw new Error(
        `Failed to provision official document store for ${lower} ${entity.id}; ` +
          `refusing to return a storeless ${lower}.`,
      );
    }
    await this.store.writeManagedFields(ensured.mountPointId, {
      ...entity,
      [this.pointerField]: ensured.mountPointId,
    });
    return ensured.mountPointId;
  }

  /**
   * Restore an entity row bound to the official store a backup carries for it.
   *
   * The one sanctioned exception to {@link create}'s fresh-store rule, and only
   * for the restore: the archive's own store for this entity is being restored
   * alongside the row, so minting a fresh one would leave the row pointing at
   * an empty store and the archived one orphaned (bug 185). The restore's claim
   * map guarantees no two rows are given the same store.
   *
   * Writes the slim row with the pointer set and does nothing else — no
   * provisioning, no store writes (the archive carries the store's files). The
   * store's rows usually arrive later in the restore than the entity's, so the
   * row is returned raw, never through the overlay, which would throw until
   * they do.
   */
  async createBoundToStore(
    data: Omit<TEntity, 'id' | 'createdAt' | 'updatedAt'>,
    mountPointId: string,
    options?: CreateOptions,
  ): Promise<TRow> {
    const label = this.store.entityLabel;
    return this.safeWrite(
      async () => {
        const entityData = {
          ...this.prepareCreateData(data),
          [this.pointerField]: mountPointId,
        } as unknown as Omit<TRow, 'id' | 'createdAt' | 'updatedAt'>;
        const created = await this._create(entityData, options);
        logger.info(`${label} restored bound to its archived store`, {
          [this.store.idLogKey]: created.id,
          name: created.name,
          mountPointId,
        });
        return created;
      },
      `Error restoring ${label.toLowerCase()} bound to its store`,
      { name: data.name, mountPointId },
    );
  }

  /**
   * Update an entity; null when no row has that id, and only then. One strict,
   * unvalidated read of the row serves the guard, the write overlay and the
   * row write, and the merged row is checked before the first store file is
   * written: an update that is refused has changed neither the row nor the
   * store. Store-resident fields are routed to the store
   * ({@link StoreOverlayBinding.applyWriteOverlay}); the remainder is written
   * through `_update`. The returned entity is overlaid, exactly as
   * {@link findById} would return it.
   */
  async update(id: string, data: Partial<TEntity>): Promise<TEntity | null> {
    const label = this.store.entityLabel;
    data = this.cleanWrite(data, id);
    return this.safeWrite(
      async () => {
        const existing = await this.readForUpdate(id);
        this.guardUpdate(existing, data);
        if (!existing) {
          logger.warn(`${label} not found for update`, { [this.store.idLogKey]: id });
          return null;
        }
        const rowPatch = this.withoutManagedFields(data) as Partial<TRow>;
        // A patch of store files alone writes no row, so it repairs nothing:
        // the row must be sound as it is.
        const sound = Object.keys(rowPatch).length > 0 ? null : this.validateStored(existing);
        if (!sound) this.mergeForUpdate(existing, rowPatch);
        logger.debug(`${label} row checked before its store is written`, { [this.store.idLogKey]: id, writesRow: !sound });

        const dbPatch = await this.store.applyWriteOverlay(id, data, existing);
        const result = Object.keys(dbPatch).length > 0 ? await this._update(id, dbPatch, existing) : sound ?? this.validateStored(existing);
        if (result && data.name !== undefined && data.name !== existing.name) {
          await this.afterRename(id);
        }
        logger.info(`${label} updated`, { [this.store.idLogKey]: id });
        // The write overlay may have provisioned a missing store; re-read the
        // pointer in that one case so the hydration sees it.
        const pointer = (result as Record<string, unknown> | null)?.[this.pointerField];
        const row = result && !pointer ? await this.readValidForUpdate(id) : result;
        return this.store.applyOverlayOne(row);
      },
      `Error updating ${label.toLowerCase()}`,
      { [this.store.idLogKey]: id },
    );
  }

  /**
   * Refuse an {@link update} whose store files could not be written, and write
   * nothing: the store takes no write, or one of the files is a hard link into
   * one that takes none. For the job child, which hands an update over instead
   * of making it. A patch of row fields alone, and a row with no store yet, are
   * the update's own to answer.
   *
   * @throws what the update would, or when the row cannot be read
   */
  async assertUpdatable(id: string, data: Partial<TEntity>): Promise<void> {
    const fields = new Set(this.store.managedFields);
    if (!Object.keys(data).some(field => fields.has(field))) return;
    const existing = await this.readForUpdate(id);
    if (!(existing as Record<string, unknown> | null)?.[this.pointerField]) return;
    await this.store.applyWriteOverlay(id, data, existing, { checkOnly: true });
  }

  /**
   * Persist ONLY the pointer on the slim row, bypassing the document-store
   * overlay entirely. Provisioning calls this to record a freshly created
   * store's id BEFORE the store files exist — the normal, overlay-applying
   * {@link update} would throw on its closing re-read.
   */
  async setOfficialMountPointId(id: string, mountPointId: string): Promise<void> {
    await this._update(id, { [this.pointerField]: mountPointId } as unknown as Partial<TRow>);
  }

  /**
   * Delete the slim row and nothing else; the official store is orphaned. A
   * project or a group with all that is its own is deleted by `deleteStoreOwner`
   * (`lib/projects/delete-owner.ts`).
   */
  async delete(id: string): Promise<boolean> {
    const label = this.store.entityLabel;
    return this.safeWrite(
      async () => {
        const result = await this._delete(id);
        if (result) {
          logger.info(`${label} deleted`, { [this.store.idLogKey]: id });
          await this.afterDelete(id);
        }
        return result;
      },
      `Error deleting ${label.toLowerCase()}`,
      { [this.store.idLogKey]: id },
    );
  }

  protected createErrorMessage(): string {
    return `Error creating ${this.store.entityLabel.toLowerCase()} entity`;
  }

  /**
   * Store-aware row transform for the base `_create` and `_update`. Strips
   * store-resident keys before the write (a row schema that knows none of
   * them — characters' — makes this a no-op).
   */
  protected toPersistedRow(validated: TRow): TRow {
    return this.withoutManagedFields(validated) as TRow;
  }

  protected updateErrorMessage(): string {
    return `Error updating ${this.store.entityLabel.toLowerCase()} entity`;
  }

  private withoutManagedFields(data: object): Record<string, unknown> {
    const kept: Record<string, unknown> = { ...data };
    for (const field of this.store.managedFields) delete kept[field as string];
    return kept;
  }
}
