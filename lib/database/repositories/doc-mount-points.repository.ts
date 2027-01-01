/**
 * Document Mount Points Repository
 *
 * Backend-agnostic repository for DocMountPoint entities.
 * Lives in the dedicated mount index database (quilltap-mount-index.db)
 * via `AbstractDedicatedDbRepository`, isolating document mount tracking
 * data from the main database.
 *
 * When the mount index DB is in degraded mode (corruption, permissions, etc.),
 * getCollection() throws and all safeQuery fallbacks kick in — returning
 * empty arrays, null, etc. The rest of the app continues normally.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { withoutDiskPaths } from '@/lib/public-error-text';
import { registerStoreDiskRoot } from '@/lib/paths/disk-roots';
import { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { CreateOptions } from './base.repository';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import { skippedIds } from './every-row';
import { TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { unitOfWork } from '../unit-of-work';
import { ensureMountPointNameUniqueIndex } from './mount-index-case-repair';
import { storeIsFrozen, storeMayBeRead } from '@/lib/mount-index/capabilities';
import { cleanFormerNames, foldStoreName, planFormerNames } from '@/lib/mount-index/store-names';
import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key';
import { docMountPoints } from '../tables/mount-index';

/** One store-stats pass per store at a time, plus one queued (#442). */
const coalesceStatsRefresh = createKeyedCoalescer('doc-mount-points.refreshStats');

/**
 * Thrown when a create or rename would give a store a name another store
 * already holds. Store names are one case-insensitive namespace.
 */
export class MountPointNameTakenError extends Error {
  readonly code = 'MOUNT_POINT_NAME_TAKEN';
  constructor(
    readonly requestedName: string,
    readonly holder: Pick<DocMountPoint, 'id' | 'name'>,
  ) {
    super(
      `A document store named "${holder.name}" already exists. Names are matched without regard to case — please choose a different name.`,
    );
    this.name = 'MountPointNameTakenError';
  }
}

/** One store's new name, for {@link DocMountPointsRepository.renameStores}. */
export interface MountPointRename {
  id: string;
  to: string;
}

/**
 * What `create` takes: a store row without the fields the repository mints.
 * `formerNames` is optional — a restore or an import may carry a store's
 * history in; everything else starts with none.
 */
export type NewDocMountPoint = Omit<DocMountPoint, 'id' | 'createdAt' | 'updatedAt' | 'formerNames'> & {
  formerNames?: string[];
};

/** The settings a conversion goes by, and so must not see change while it runs. */
export type ConversionBoundSettings = Partial<
  Pick<DocMountPoint, 'basePath' | 'mountType' | 'includePatterns' | 'excludePatterns' | 'enabled'>
>;

/** What {@link DocMountPointsRepository.updateSettingsUnlessConverting} can change. */
export type StoreSettings = ConversionBoundSettings & Partial<Pick<DocMountPoint, 'name' | 'storeType'>>;

/** One store as {@link DocMountPointsRepository.readStoreColumns} answers it. */
export interface StoreColumns {
  id: string;
  name: string;
  mountType: string | null;
  storeType: string | null;
}

/** Parse the `formerNames` column as raw SQL reads it (JSON text). */
function parseFormerNamesColumn(raw: unknown): string[] {
  if (Array.isArray(raw)) return cleanFormerNames(raw);
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? cleanFormerNames(parsed) : [];
  } catch {
    return [];
  }
}

/** {@link DocMountPointsRepository.renameStores} once the table is there; inside another unit of work, a part of it. */
function renameStoresInUnit(renames: ReadonlyArray<MountPointRename>, now: string): void {
  unitOfWork('mountIndex', 'Store rename', ({ db }) => {
    const rows = db.prepare(`SELECT "id", "name", "formerNames" FROM "doc_mount_points"`).all() as Array<{
      id: string;
      name: string;
      formerNames: unknown;
    }>;
    const stored = new Map(rows.map((row) => [row.id, row.formerNames]));
    const stores = rows.map((row) => ({
      id: row.id,
      name: row.name,
      formerNames: parseFormerNamesColumn(row.formerNames),
    }));

    const known = new Set(stores.map((store) => store.id));
    const applicable = renames.filter((rename) => known.has(rename.id));
    const finalName = new Map(stores.map((store) => [store.id, store.name]));
    for (const rename of applicable) finalName.set(rename.id, rename.to);
    for (const rename of applicable) {
      const wanted = foldStoreName(rename.to);
      for (const [otherId, otherName] of finalName) {
        if (otherId === rename.id || foldStoreName(otherName) !== wanted) continue;
        logger.warn('Refused a document-store name another store holds', {
          name: rename.to,
          mountPointId: rename.id,
          holderId: otherId,
        });
        throw new MountPointNameTakenError(rename.to, { id: otherId, name: otherName });
      }
    }

    const setName = db.prepare(`UPDATE "doc_mount_points" SET "name" = ?, "updatedAt" = ? WHERE "id" = ?`);
    for (const rename of applicable) setName.run(`__renaming__ ${rename.id}`, now, rename.id);
    for (const rename of applicable) setName.run(rename.to, now, rename.id);

    // The plan reports a list that differs from the parsed one; a column
    // holding anything but that list as JSON (unparseable text, a null) is
    // rewritten too.
    const former = planFormerNames(stores, applicable);
    for (const store of stores) {
      if (!former.has(store.id) && stored.get(store.id) !== JSON.stringify(store.formerNames)) {
        former.set(store.id, store.formerNames);
      }
    }
    const setFormerNames = db.prepare(
      `UPDATE "doc_mount_points" SET "formerNames" = ?, "updatedAt" = ? WHERE "id" = ?`,
    );
    for (const [storeId, list] of former) setFormerNames.run(JSON.stringify(list), now, storeId);

    logger.debug('Document stores renamed', {
      renamed: applicable.length,
      skipped: renames.length - applicable.length,
      formerNameListsChanged: former.size,
    });
  });
}

/**
 * {@link DocMountPointsRepository.updateSettingsUnlessConverting} once the table is there. Synchronous, and
 * inside another unit of work a part of it: the swap of a store's contents writes the settings with them
 * (`lib/mount-index/swap-store.ts`).
 *
 * @throws {MountPointNameTakenError} when another store holds the name
 */
export function writeSettingsUnlessConverting(id: string, settings: StoreSettings, now: string): boolean {
  const bound: Array<[string, unknown]> = [];
  if (settings.basePath !== undefined) bound.push(['basePath', settings.basePath]);
  if (settings.mountType !== undefined) bound.push(['mountType', settings.mountType]);
  if (settings.includePatterns !== undefined) bound.push(['includePatterns', JSON.stringify(settings.includePatterns)]);
  if (settings.excludePatterns !== undefined) bound.push(['excludePatterns', JSON.stringify(settings.excludePatterns)]);
  if (settings.enabled !== undefined) bound.push(['enabled', settings.enabled ? 1 : 0]);
  const columns = [...bound];
  if (settings.storeType !== undefined) columns.push(['storeType', settings.storeType]);
  const { name } = settings;

  const written = unitOfWork('mountIndex', 'Store settings', ({ db }) => {
    const info = db
      .prepare(
        `UPDATE "doc_mount_points"
            SET ${columns.map(([column]) => `"${column}" = ?, `).join('')}"updatedAt" = ?
          WHERE "id" = ?${
            bound.length > 0
              ? ` AND COALESCE("conversionStatus", 'idle') NOT IN ('converting', 'deconverting')`
              : ''
          }`,
      )
      .run(...columns.map(([, value]) => value), now, id);
    if (info.changes === 0) return false;
    const row = db.prepare(`SELECT "name" FROM "doc_mount_points" WHERE "id" = ?`).get(id) as { name: string };
    // A name that is taken throws, and takes the settings above back with it.
    if (name !== undefined && name !== row.name) renameStoresInUnit([{ id, to: name }], now);
    return true;
  });
  logger.debug('Settings change on a document store', {
    mountPointId: id, settings: columns.map(([column]) => column), named: name !== undefined, written,
  });
  return written;
}

/**
 * Document Mount Points Repository
 * Implements CRUD operations and queries for document mount points.
 * Uses the mount index database instead of the main database.
 */
export class DocMountPointsRepository extends AbstractDedicatedDbRepository<DocMountPoint> {
  constructor() {
    super(docMountPoints, { acquireDb: requireMountIndexDb });
  }

  /**
   * Every store, or a throw when they cannot be read: for a caller that must
   * not mistake "could not be read" for "none" (an export).
   *
   * @throws whatever the read threw
   */
  async findAllOrThrow(): Promise<DocMountPoint[]> {
    const stores = await this._findAllOrThrow();
    logger.debug('Read every document store (strict)', { found: stores.length });
    return stores;
  }

  /**
   * What every store is called and what kind it is, from the columns alone: a
   * store whose row is damaged is in it, with its columns as they are stored. For
   * a caller that has to know of each store there is (which names are taken,
   * whether a damaged one could be the one it looks for). The values are not
   * checked; `null` is a column that holds no text.
   *
   * @throws RepositoryReadError
   */
  async readStoreColumns(): Promise<StoreColumns[]> {
    return this.safeQuery(async () => {
      const rows = (await this.ensureRawDb())
        .prepare(`SELECT "id", "name", "mountType", "storeType" FROM "doc_mount_points"`)
        .all() as Array<Record<keyof StoreColumns, unknown>>;
      logger.debug('Read the names and kinds of the stores', { stores: rows.length });
      const text = (value: unknown) => (typeof value === 'string' ? value : null);
      return rows.map((row) => ({ id: String(row.id), name: text(row.name) ?? '', mountType: text(row.mountType), storeType: text(row.storeType) }));
    }, 'Error reading the names and kinds of the stores');
  }

  /**
   * Inline column migrations and the name-collision repair, run once after
   * the generated DDL on first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    // Migration: add totalSizeBytes column if missing (added after initial schema)
    const columns = db.pragma(`table_info(${this.collectionName})`) as Array<{ name: string }>;
    if (!columns.some(c => c.name === 'totalSizeBytes')) {
      db.exec(`ALTER TABLE "${this.collectionName}" ADD COLUMN "totalSizeBytes" INTEGER NOT NULL DEFAULT 0`);
      logger.info('Migrated doc_mount_points: added totalSizeBytes column');
    }

    // Migration: add conversionStatus / conversionError for storage-backend
    // conversion tracking (filesystem ↔ database). Default 'idle' preserves
    // existing behaviour for rows created before this feature shipped.
    if (!columns.some(c => c.name === 'conversionStatus')) {
      db.exec(`ALTER TABLE "${this.collectionName}" ADD COLUMN "conversionStatus" TEXT NOT NULL DEFAULT 'idle'`);
      logger.info('Migrated doc_mount_points: added conversionStatus column');
    }
    if (!columns.some(c => c.name === 'conversionError')) {
      db.exec(`ALTER TABLE "${this.collectionName}" ADD COLUMN "conversionError" TEXT DEFAULT NULL`);
      logger.info('Migrated doc_mount_points: added conversionError column');
    }

    // Migration: add storeType to classify stores by content kind
    // ('documents' | 'character'). Default 'documents' preserves existing rows.
    if (!columns.some(c => c.name === 'storeType')) {
      db.exec(`ALTER TABLE "${this.collectionName}" ADD COLUMN "storeType" TEXT NOT NULL DEFAULT 'documents'`);
      logger.info('Migrated doc_mount_points: added storeType column');
    }

    // Migration: add formerNames, the names a store used to carry, so an
    // address written before a rename still reaches it. Existing stores start
    // with none.
    if (!columns.some(c => c.name === 'formerNames')) {
      db.exec(`ALTER TABLE "${this.collectionName}" ADD COLUMN "formerNames" TEXT NOT NULL DEFAULT '[]'`);
      logger.info('Migrated doc_mount_points: added formerNames column');
    }

    // Store names form one case-insensitive namespace (a name is an address
    // in qtap:// URIs and every doc tool). Repair any surviving collisions,
    // then keep the unique index in place. Runs every init; a no-op scan when
    // the invariant holds.
    ensureMountPointNameUniqueIndex(db);
  }

  /**
   * Every row read or written passes here. Its folder is one no answer may
   * name, and what a failed scan or conversion left on it is told without a
   * path (its own folder apart, which the row carries anyway): rows written by
   * an earlier version hold the raw error.
   */
  protected override parseEntity(data: unknown): DocMountPoint {
    const store = super.parseEntity(data);
    registerStoreDiskRoot(store.basePath);
    const told = (text: string | null | undefined) => (text ? withoutDiskPaths(text, [store.basePath ?? '']) : text);
    if (!store.lastScanError && !store.conversionError) return store;
    return { ...store, lastScanError: told(store.lastScanError), conversionError: told(store.conversionError) };
  }

  // ============================================================================
  // Abstract method implementations
  // ============================================================================

  /**
   * Create a store. Refuses a name another store already holds, ignoring case
   * ({@link MountPointNameTakenError}); a caller that wants a free name picks
   * one with `nextUniqueMountPointName` first.
   *
   * The new name stops being any other store's former name (the holder of a
   * name always wins the address), and former names the row carries in are
   * kept only where no store holds or used to hold them.
   */
  async create(data: NewDocMountPoint, options?: CreateOptions): Promise<DocMountPoint> {
    const all = await this.findAll();
    this.assertNameFreeAmong(all, data.name, null);

    const taken = foldStoreName(data.name);
    const claimed = new Set<string>([taken]);
    for (const mp of all) {
      claimed.add(foldStoreName(mp.name));
      for (const former of mp.formerNames ?? []) claimed.add(foldStoreName(former));
    }
    const formerNames = cleanFormerNames(data.formerNames).filter((name) => !claimed.has(foldStoreName(name)));

    for (const mp of all) {
      const held = mp.formerNames ?? [];
      const kept = held.filter((name) => foldStoreName(name) !== taken);
      if (kept.length === held.length) continue;
      logger.debug('A new document store takes a name another used to carry', {
        name: data.name,
        formerHolderId: mp.id,
      });
      await this._update(mp.id, { formerNames: kept } as Partial<DocMountPoint>);
    }

    return this._create({ ...data, formerNames }, options);
  }

  /**
   * Update a store. A rename is refused when another store holds the name,
   * and goes through {@link renameStores}, which records the name given up.
   * `formerNames` is the repository's to keep: a caller's copy is ignored.
   */
  async update(id: string, data: Partial<DocMountPoint>): Promise<DocMountPoint | null> {
    const { formerNames: _repositoryKept, name, ...rest } = data;
    if (name === undefined) return this._update(id, rest as Partial<DocMountPoint>);

    const existing = await this.readForUpdate(id);
    if (!existing) return this._update(id, rest as Partial<DocMountPoint>);
    // The whole patch is checked first, so that a refused one has not renamed the store.
    this.mergeForUpdate(existing, { ...rest, name });
    if (name !== existing.name) await this.renameStores([{ id, to: name }]);
    return Object.keys(rest).length > 0 ? this._update(id, rest as Partial<DocMountPoint>) : this.readValidForUpdate(id);
  }

  /**
   * Rename stores, and keep every store's former names in step — the one
   * write of `doc_mount_points.name` after a store exists. An operator's
   * rename is one entry; the naming reconcile passes its whole plan.
   *
   * One transaction, in two phases (every renamed row to a placeholder, then
   * to its final name), so stores may swap names without tripping the unique
   * name index. Throws {@link MountPointNameTakenError}, changing nothing,
   * when a rename would leave two stores with one name. A rename of a store
   * that no longer exists is skipped.
   *
   * With no renames it still brings the former names in line with the rules
   * in `store-names.ts`, which is how the reconcile repairs rows that drifted.
   */
  async renameStores(renames: ReadonlyArray<MountPointRename>): Promise<void> {
    await this.ensureRawDb();
    renameStoresInUnit(renames, this.getCurrentTimestamp());
  }

  /** The store, other than `exceptId`, that holds this name (ignoring case), if any. */
  async findNameHolder(name: string, exceptId: string | null): Promise<DocMountPoint | null> {
    return this.nameHolderAmong(await this.findAll(), name, exceptId);
  }

  private nameHolderAmong(all: DocMountPoint[], name: string, exceptId: string | null): DocMountPoint | null {
    const needle = foldStoreName(name);
    return all.find((mp) => mp.id !== exceptId && foldStoreName(mp.name) === needle) ?? null;
  }

  private assertNameFreeAmong(all: DocMountPoint[], name: string, exceptId: string | null): void {
    const holder = this.nameHolderAmong(all, name, exceptId);
    if (holder) {
      logger.warn('Refused a document-store name another store holds', {
        name,
        mountPointId: exceptId,
        holderId: holder.id,
      });
      throw new MountPointNameTakenError(name, holder);
    }
  }

  // ============================================================================
  // Custom query methods
  // ============================================================================

  /**
   * The stores that may be read: every one that is switched on, and every frozen
   * one (`storeMayBeRead`, `lib/mount-index/capabilities.ts`). This is the list for
   * a reader; {@link findEnabled} is for work that writes or indexes.
   */
  async findReadable(): Promise<DocMountPoint[]> {
    return (await this.findReadableWithUnread()).stores;
  }

  /**
   * {@link findReadable}, with the ids of the stores whose rows do not fit the
   * schema. A list of rows leaves such a store out, even in the strict scope, so
   * whoever says "in no store" has to ask here. One that is certainly not to be
   * read is in neither list; what its damaged row says of the rest is not known.
   */
  async findReadableWithUnread(): Promise<{ stores: DocMountPoint[]; unread: string[] }> {
    const { stores: all, unread } = await this.listWithUnread({});
    const stores = all.filter(storeMayBeRead);
    logger.debug('Listed the stores that may be read', {
      stores: stores.length, frozen: stores.filter(storeIsFrozen).length, outOfSight: all.length - stores.length, unread: unread.length,
    });
    return { stores, unread };
  }

  /**
   * The stores that are switched on: for the scan, the watcher and the embedding,
   * which a frozen store does not have, and for a list of places to save to. A
   * reader asks {@link findReadable}.
   */
  async findEnabled(): Promise<DocMountPoint[]> {
    return (await this.findEnabledWithUnread()).stores;
  }

  /**
   * {@link findEnabled}, with the ids of the enabled stores whose rows do not
   * fit the schema.
   */
  async findEnabledWithUnread(): Promise<{ stores: DocMountPoint[]; unread: string[] }> {
    return this.listWithUnread({ enabled: true });
  }

  private async listWithUnread(filter: TypedQueryFilter<DocMountPoint>): Promise<{ stores: DocMountPoint[]; unread: string[] }> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const { rows: stores, skipped } = this.keepSound(await collection.find(filter));
        return { stores, unread: skippedIds(skipped) };
      },
      'Error listing mount points',
      {},
      { stores: [], unread: [] }
    );
  }

  /**
   * Find readable mount points whose name matches (case-insensitive, trimmed).
   * Names are kept unique (case-insensitively) at the write chokepoints and by
   * the boot-time repair, but there is no DB constraint — a restore of legacy
   * data can hold duplicates until the next boot — so this still returns an
   * array. Producers use the count to decide whether a `qtap://` URI can
   * safely use the readable name form or must fall back to the UUID escape
   * hatch (see `formatDocStoreUri`).
   * @param name The mount-point name to match
   * @returns Promise<DocMountPoint[]> Matching mount points
   */
  async findByName(name: string): Promise<DocMountPoint[]> {
    return this.safeQuery(
      async () => {
        const readable = await this.findReadable();
        const needle = name.trim().toLowerCase();
        return readable.filter(mp => mp.name.trim().toLowerCase() === needle);
      },
      'Error finding mount points by name',
      { name },
      []
    );
  }

  /**
   * Count readable mount points whose name matches (case-insensitive). A result
   * greater than 1 means the name is ambiguous and a `qtap://` URI must use the
   * mount-point UUID rather than the name.
   * @param name The mount-point name to match
   * @returns Promise<number> Count of matching mount points
   */
  async countByName(name: string): Promise<number> {
    const matches = await this.findByName(name);
    return matches.length;
  }

  /**
   * Change a store's settings in one transaction, all of them or none; answers
   * whether they were written. A patch that names a setting a conversion goes by
   * ({@link ConversionBoundSettings}) is written only while none holds the
   * store. `false` is also the answer for a store that does not exist.
   *
   * {@link update} would check nothing: a conversion that claimed the store
   * after the caller looked would then end with settings it never saw (or be
   * undone by them). It also renames before it writes the rest.
   *
   * Parent only, for the same reason as {@link beginConversion}.
   *
   * @throws {MountPointNameTakenError} when another store holds the name
   */
  async updateSettingsUnlessConverting(
    id: string,
    settings: StoreSettings,
  ): Promise<boolean> {
    await this.ensureRawDb();
    return writeSettingsUnlessConverting(id, settings, this.getCurrentTimestamp());
  }

  /**
   * Write a store's counts, after something changed its index outside a scan
   * (the folder watcher). It leaves the scan's mark and date alone: they belong
   * to the scan, which may be running ({@link updateLastScanned} is its end).
   * A store that was deleted meanwhile is left alone.
   */
  async updateTotals(id: string, totals: { files: number; bytes: number; linkChunks: number }): Promise<void> {
    const updated = await this._update(id, {
      fileCount: totals.files,
      chunkCount: totals.linkChunks,
      totalSizeBytes: totals.bytes,
    } as Partial<DocMountPoint>);
    logger.debug('Store counts written', { mountPointId: id, ...totals, written: updated !== null });
  }

  /**
   * End a scan that succeeded: release its claim, and record when it was and
   * what it counted. Only a scan calls this; a recount is {@link updateTotals}.
   *
   * A store that is frozen by now, and has no date yet, gets none: it was frozen
   * during its first scan, and the date would open it by itself (`storeOutOfSight`).
   * What the scan indexed stays, and the scan that unfreezing starts goes on from it.
   * @param totals The counts, or null when they could not be read: the scan is
   *   over all the same, and the store keeps the counts it had
   */
  async updateLastScanned(id: string, totals: { files: number; bytes: number; linkChunks: number } | null): Promise<void> {
    await this.safeWrite(
      async () => {
        const now = await this.readForUpdate(id);
        const frozenMeanwhile = now !== null && storeIsFrozen(now) && !now.lastScannedAt;
        if (frozenMeanwhile) logger.info('A store was frozen during its first scan; it stays out of sight', { mountPointId: id });
        const updated = await this._update(id, {
          ...(frozenMeanwhile ? {} : { lastScannedAt: this.getCurrentTimestamp() }),
          scanStatus: 'idle',
          ...(totals && { fileCount: totals.files, chunkCount: totals.linkChunks, totalSizeBytes: totals.bytes }),
        } as Partial<DocMountPoint>, now ?? undefined);

        if (!updated) {
          throw new Error(`Mount point not found for scan update: ${id}`);
        }
      },
      'Error updating last scanned for mount point',
      { id, ...totals }
    );
  }

  /**
   * Recompute and update cached stats (fileCount, chunkCount, totalSizeBytes)
   * from the actual file and chunk records. Called after single-file reindexing
   * to keep summary stats accurate without requiring a full scan.
   */
  async refreshStats(id: string): Promise<void> {
    // Coalesced per store (#442): a request made during a pass is served by
    // the next one. That bounds concurrency, not the number of passes — a
    // steady stream of writes (a Search & Replace) still starts about one
    // pass per write — so the pass counts in SQL and never builds a row per
    // file or chunk. Hydrating them here, chunk vectors and all, once per
    // write, is what ran the parent out of memory.
    return coalesceStatsRefresh(id, async () => {
      logger.debug('Refreshing store stats', { mountPointId: id });
      await this.safeWrite(
        async () => {
          // A pass queued by the store's last writes can start after the
          // store was deleted; there is nothing left to update.
          if (!(await this.exists(id))) {
            logger.debug('Store stats not refreshed: the store was deleted', { mountPointId: id });
            return;
          }
          const { getRepositories } = await import('./index');
          const repos = getRepositories();

          const files = await repos.docMountFiles.countByMountPointId(id);
          const chunkCount = await repos.docMountChunks.countByMountPointId(id);
          if (files === null || chunkCount === null) {
            logger.debug('Store stats left as they were: the mount index could not be counted', {
              mountPointId: id,
            });
            return;
          }

          const fileCount = files.files;
          const totalSizeBytes = files.bytes;

          await this._update(id, {
            fileCount,
            chunkCount,
            totalSizeBytes,
          } as Partial<DocMountPoint>);
        },
        'Error refreshing mount point stats',
        { id }
      );
    });
  }

  /**
   * Update the backend-storage conversion status of a mount point
   * (filesystem ↔ database). Use this to drive UI badges during Convert /
   * Deconvert operations and to record failure messages on error.
   */
  async updateConversionStatus(
    id: string,
    status: 'idle' | 'converting' | 'deconverting' | 'error',
    error?: string
  ): Promise<void> {
    await this.safeWrite(
      async () => {

        const updateData: Partial<DocMountPoint> = {
          conversionStatus: status,
        };
        if (status === 'error' && error) {
          updateData.conversionError = error;
        } else if (status !== 'error') {
          updateData.conversionError = null;
        }

        const updated = await this._update(id, updateData);

        if (!updated) {
          throw new Error(`Mount point not found for conversion status update: ${id}`);
        }
      },
      'Error updating conversion status for mount point',
      { id, status }
    );
  }

  /**
   * Claim a store for a conversion: set `conversionStatus` to `status` only
   * if no conversion and no scan holds the store, in one statement, and say
   * whether the claim took. This is the compare-and-set behind Convert and
   * Deconvert; `updateConversionStatus` is a plain write and is for moving a
   * claimed store on (to `idle` or `error`), never for starting.
   *
   * A status column that is NULL (a row older than the column's default)
   * counts as idle. A store that does not exist is not claimed.
   *
   * Parent only: it reports what the statement changed, which a buffered
   * write in the job child cannot.
   */
  async beginConversion(id: string, status: 'converting' | 'deconverting'): Promise<boolean> {
    const db = await this.ensureRawDb();
    const info = db
      .prepare(
        `UPDATE "${this.collectionName}"
            SET "conversionStatus" = ?, "conversionError" = NULL, "updatedAt" = ?
          WHERE "id" = ?
            AND COALESCE("conversionStatus", 'idle') NOT IN ('converting', 'deconverting')
            AND COALESCE("scanStatus", 'idle') <> 'scanning'`,
      )
      .run(status, this.getCurrentTimestamp(), id);
    const claimed = info.changes > 0;
    logger.debug('Conversion claim on a document store', { mountPointId: id, status, claimed });
    return claimed;
  }

  /**
   * Claim a store for a scan: set `scanStatus` to `scanning` only if no scan
   * and no conversion holds the store, in one statement, and say whether the
   * claim took. The scan a deconversion runs on its own store does not come
   * through here (the conversion already holds the store).
   *
   * Parent only, for the same reason as {@link beginConversion}.
   */
  async beginScan(id: string): Promise<boolean> {
    const db = await this.ensureRawDb();
    const info = db
      .prepare(
        `UPDATE "${this.collectionName}"
            SET "scanStatus" = 'scanning', "lastScanError" = NULL, "updatedAt" = ?
          WHERE "id" = ?
            AND COALESCE("scanStatus", 'idle') <> 'scanning'
            AND COALESCE("conversionStatus", 'idle') NOT IN ('converting', 'deconverting')`,
      )
      .run(this.getCurrentTimestamp(), id);
    const claimed = info.changes > 0;
    logger.debug('Scan claim on a document store', { mountPointId: id, claimed });
    return claimed;
  }

  /**
   * Update the scan status of a mount point
   * @param id The mount point ID
   * @param status The new scan status
   * @param error Optional error message when status is 'error'
   */
  async updateScanStatus(
    id: string,
    status: 'idle' | 'scanning' | 'error',
    error?: string
  ): Promise<void> {
    await this.safeWrite(
      async () => {

        const updateData: Partial<DocMountPoint> = {
          scanStatus: status,
        };
        if (status === 'error' && error) {
          updateData.lastScanError = error;
        } else if (status !== 'error') {
          updateData.lastScanError = null;
        }

        const updated = await this._update(id, updateData);

        if (!updated) {
          throw new Error(`Mount point not found for status update: ${id}`);
        }
      },
      'Error updating scan status for mount point',
      { id, status }
    );
  }
}
