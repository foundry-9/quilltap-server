/**
 * Official Document-Store Lifecycle — server-only, shared core.
 *
 * Single implementation of the "find / adopt / create" flow that provisions an
 * entity's canonical "official" document store and persists the FK on the
 * entity row. `ensure-owner-store.ts` builds an {@link EnsureOfficialStoreConfig}
 * per owner kind (project, group) and `character-vault.ts` builds one for a
 * character's vault; they differ in naming, store shape, how they adopt (by
 * link for owners, by name for vaults) and what a fresh store is seeded with.
 *
 * Imports the repository factory (for `findAll` / `create`), which transitively
 * pulls in node-only modules. Kept separate from the `*-store-naming.ts`
 * pure-function modules so those remain client-safe.
 *
 * @module mount-index/ensure-official-store
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/locator';
import { loggedUnreadable } from '@/lib/database/log-unreadable';
import type { EveryRow, SkippedRow } from '@/lib/database/repositories/every-row';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { InvalidRowError, RepositoryReadError } from '@/lib/database/repository-errors';
import type { StoreColumns } from '@/lib/database/repositories/doc-mount-points.repository';
import { foldStoreName } from './store-names';
import { nextUniqueMountPointName } from './unique-mount-point-name';

/** Minimal shape of the raw entity row this flow needs. */
export interface OfficialStoreEntityRow {
  officialMountPointId?: string | null;
}

/** A store a flow may adopt instead of creating one. */
export interface AdoptableStore {
  id: string;
  name: string;
}

/** Told of a store the moment it has been made, before anything else can fail. Never of one that was found or adopted. */
export type OnStoreMade = (store: AdoptableStore) => void;

/**
 * Remove a store that was made for an owner who could not be made after all.
 * Only for one that {@link OnStoreMade} told of in the same call: it is nobody's
 * and nobody has had it, so nothing is asked first. A person's delete is `deleteStore`.
 *
 * @throws when it could not be removed; it is whole then
 */
export async function discardMadeStore(mountPointId: string): Promise<void> {
  // Lazy: keeps the database client out of everything that only names or finds stores.
  const { deleteStoreCascade } = await import('./delete-store-cascade');
  deleteStoreCascade(mountPointId);
  logger.info('Removed the document store of an owner that could not be made', { mountPointId });
}

/**
 * Per-entity wiring for {@link ensureOfficialStore}. Everything that differs
 * between the owners — projects, groups, character vaults — is expressed here;
 * the resolution order, the create payload, and logging are owned by the core.
 */
export interface EnsureOfficialStoreConfig {
  /** Lowercase entity noun used in log messages, e.g. `'project'` / `'character'`. */
  entityLabel: string;
  /** Capitalised entity noun used in log messages, e.g. `'Project'` / `'Character'`. */
  entityLabelCapitalized: string;
  /** Log-context key for the entity id, e.g. `'projectId'` / `'characterId'`. */
  entityIdLogKey: string;
  /** The name a fresh store is given (before collision suffixing). */
  storeNameFor(entityName: string): string;
  /** `storeType` and `includePatterns` of a fresh store. */
  storeShape: { storeType: 'documents' | 'character'; includePatterns: string[] };
  /** Read the RAW entity row (never the overlay-applied read). */
  findEntityRaw(entityId: string): Promise<OfficialStoreEntityRow | null>;
  /**
   * When the row's pointer names a mount point that does not exist: `'heal'`
   * provisions a fresh store (projects, groups); `'trust'` returns the pointer
   * as it is (character vaults — a mount-index read can miss mid cloud
   * materialisation, and re-pointing a character away from its real vault on
   * a transient miss would orphan it).
   */
  stalePointer: 'heal' | 'trust';
  /**
   * A store to adopt before creating one, or null. Null makes a new store, so a
   * damaged row that may be the entity's store throws. It is called with the
   * repositories' fallbacks off. `ownName` is what a new store would be called.
   */
  findAdoptable(entityId: string, ownName: string): Promise<AdoptableStore | null>;
  /** FK write — must not re-read the store overlay; may verify the write stuck. */
  setOfficialMountPointId(entityId: string, mountPointId: string): Promise<void>;
  /** Link a freshly created store to the entity, where the owner keeps link rows. */
  link?(entityId: string, mountPointId: string): Promise<unknown>;
  /** Populate a freshly created store's structure (a character vault's scaffold). */
  afterCreate?(mountPointId: string): Promise<unknown>;
}

/** The error for a damaged row that may be, or may lead to, the store an owner has already. */
export function undecidable(table: string, { id, issues }: SkippedRow): InvalidRowError {
  return loggedUnreadable(
    new InvalidRowError(table, id, issues),
    'An owner may have a store already, and its row is damaged; no store was made or adopted',
    { table, rowId: id },
  );
}

/** Whether the columns of a store, damaged or not, rule it out as a project's or a group's own. */
function isNeverAnOwnersStore({ mountType, storeType }: StoreColumns): boolean {
  return mountType === 'filesystem' || mountType === 'obsidian' || storeType === 'character';
}

/** What {@link findAdoptableLinkedStore} looks among, and by which names. */
export interface LinkedStoreSearch {
  ownerId: string;
  links: {
    readEveryOfOwner(ownerId: string): Promise<EveryRow<{ mountPointId: string }>>;
    readLinkedStoreIds(ownerId: string): Promise<Array<{ linkId: string | null; mountPointId: string | null }>>;
  };
  linksTable: string;
  /** Which of these stores are somebody else's already, or built in. Throws when that cannot be read. */
  heldByOthers(mountPointIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** The name that a store made for this owner now would have. */
  ownName: string;
  /**
   * The names, folded ({@link foldStoreName}), of the stores that other owners
   * with no usable pointer would look for. `existingStoreIds` are all the stores
   * there are. Throws when that cannot be read.
   */
  namesOthersLookFor(existingStoreIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** Whether a name is of the form that a store made for such an owner has. */
  isOwnStoreName(name: string): boolean;
}

/**
 * The project / group adoption rule: an existing link to a database-backed
 * `documents` store. The one that carries the owner's own-store name comes
 * first, then one named as such stores are, then any.
 *
 * A store that somebody else points at is theirs and no candidate, whatever it
 * is called: two owners can share a name, and a store keeps its name when its
 * owner is renamed. Two owners of one store share one set of settings and files.
 * A built-in store is no candidate either: a setting points at it, and no owner.
 *
 * A linked store that is gone is passed over, and so is a damaged one that by
 * its columns is no such store, or that is no candidate. Any other damaged row,
 * of a linked store or of a link to one, may be the owner's: without a sound
 * store of the owner's own name that throws, because to adopt another or to make
 * one could leave the owner's behind.
 *
 * Without a store of its own name an owner may be a guest of every store it is
 * linked to. So one that has the own-store name of another owner who has lost
 * the pointer too is left for that owner.
 *
 * @throws when a read fails, or an `InvalidRowError` for such a row
 */
export async function findAdoptableLinkedStore(
  { ownerId, links, linksTable, heldByOthers, ownName, namesOthersLookFor, isOwnStoreName }: LinkedStoreSearch,
): Promise<AdoptableStore | null> {
  const repos = getRepositories();
  const linkRows = await links.readEveryOfOwner(ownerId);
  if (linkRows.rows.length === 0 && linkRows.skipped.length === 0) return null;
  const stores = await repos.docMountPoints.readEvery();
  const linked = new Set(linkRows.rows.map(l => l.mountPointId));
  const named = linkRows.skipped.length > 0 ? await links.readLinkedStoreIds(ownerId) : [];
  const held = await heldByOthers([...linked, ...named.flatMap(({ mountPointId }) => mountPointId ?? [])]);
  const byId = new Map(stores.rows.map(s => [s.id, s]));
  // In the order of the links, which decides between two that would do.
  const eligible = [...linked].flatMap(id => byId.get(id) ?? []).filter(
    s => !held.has(s.id) && s.mountType === 'database' && (s.storeType ?? 'documents') === 'documents',
  );
  const answer = (s: AdoptableStore) => ({ id: s.id, name: s.name });
  const own = eligible.find(s => foldStoreName(s.name) === foldStoreName(ownName));
  if (own) return answer(own);

  const damagedStores = stores.skipped.filter(({ id }) => id !== null && linked.has(id));
  if (damagedStores.length > 0 || linkRows.skipped.length > 0) {
    const columns = new Map((await repos.docMountPoints.readStoreColumns()).map(s => [s.id, s]));
    const mayBeTheOwners = (id: string) => {
      const store = columns.get(id);
      return !!store && !held.has(id) && !isNeverAnOwnersStore(store);
    };
    const damagedStore = damagedStores.find(({ id }) => mayBeTheOwners(id!));
    if (damagedStore) throw undecidable('doc_mount_points', damagedStore);
    const damagedLink = linkRows.skipped.find(({ id }) =>
      named.some(({ linkId, mountPointId }) => linkId === id && (mountPointId === null || mayBeTheOwners(mountPointId))));
    if (damagedLink) throw undecidable(linksTable, damagedLink);
    logger.debug('Passed over damaged rows that are not the store of the owner', {
      ownerId, stores: damagedStores.length, links: linkRows.skipped.length,
    });
  }

  if (held.size > 0) {
    logger.debug('Passed over linked stores that are somebody else\'s or built in', { ownerId, mountPointIds: [...held] });
  }
  if (eligible.length === 0) return null;
  const lookedFor = await namesOthersLookFor([...stores.rows, ...stores.skipped].flatMap(({ id }) => id ?? []));
  const free = eligible.filter(s => !lookedFor.has(foldStoreName(s.name)));
  if (free.length < eligible.length) {
    logger.debug('Left linked stores for the owners they are named after, who have no store now', {
      ownerId, mountPointIds: eligible.filter(s => !free.includes(s)).map(s => s.id),
    });
  }
  const adoptable = free.find(s => isOwnStoreName(s.name)) ?? free[0] ?? null;
  return adoptable ? answer(adoptable) : null;
}

/** What a store made for an owner of this name is called, before a collision suffix. */
export function nameOfNewStore(storeNameFor: EnsureOfficialStoreConfig['storeNameFor'], ownerName: string): string {
  return storeNameFor((ownerName || 'Untitled').trim()).slice(0, 200);
}

/**
 * Whether a store is there, damaged or not.
 *
 * @throws when that cannot be read
 */
export async function storeExists(mountPointId: string): Promise<boolean> {
  const existing = await getRepositories().docMountPoints.findExistingIds([mountPointId]);
  if (existing) return existing.has(mountPointId);
  throw loggedUnreadable(
    new RepositoryReadError('doc_mount_points', 'Error looking up whether a store is there', { cause: 'the mount index gave no answer' }),
    'Whether a store is still there could not be read; none was made or adopted in its place',
    { mountPointId },
  );
}

/**
 * Find or create the entity's canonical "official" document store and return
 * its mount-point ID. Idempotent.
 *
 * Resolution order:
 *   1. If `entity.officialMountPointId` is set and the mount point still
 *      exists, return it. A damaged row exists.
 *   2. If the owner's rule finds a store to adopt (`findAdoptable`; for a
 *      project or a group that is {@link findAdoptableLinkedStore}), write its
 *      ID to the entity FK and return it.
 *   3. Otherwise create a fresh `<prefix><name>` mount point (using
 *      `nextUniqueMountPointName` for collision handling), insert the link,
 *      write the ID to the entity FK, and return it.
 *
 * Returns `{ mountPointId, created }` where `created` is true when this call
 * created a new mount point (vs. adopting/finding an existing one), or null
 * when there is no such entity.
 *
 * Every read before a store is adopted or made is strict. "Could not be read"
 * taken for "has none" gave the owner a second, empty store.
 *
 * @throws when a read fails, or a damaged row leaves it open which store is the
 *   entity's; nothing was adopted or made then
 */
export async function ensureOfficialStore(
  config: EnsureOfficialStoreConfig,
  entityId: string,
  entityName: string,
  onMade?: OnStoreMade,
): Promise<{ mountPointId: string; created: boolean; adopted?: boolean } | null> {
  const repos = getRepositories();

  // Read the RAW row, never the overlay-applied `findById`. Provisioning runs
  // BEFORE the store files exist (entity creation, startup backfill, and the
  // cutover migration all call this), so the store-only overlay would throw
  // a `*StoreUnavailableError` (missing properties.json) or, mid-migration,
  // the schema-validating read can reject a legacy wide row. We only need the
  // entity's existence, name, and `officialMountPointId` — all raw-row fields.
  const entity = await withStrictRepositoryFailures(() => config.findEntityRaw(entityId));
  if (!entity) {
    logger.warn(`ensure${config.entityLabelCapitalized}OfficialStore: ${config.entityLabel} not found`, {
      [config.entityIdLogKey]: entityId,
    });
    return null;
  }

  // 1. Existing FK still valid?
  if (entity.officialMountPointId) {
    if (config.stalePointer === 'trust') {
      return { mountPointId: entity.officialMountPointId, created: false };
    }
    if (await storeExists(entity.officialMountPointId)) {
      return { mountPointId: entity.officialMountPointId, created: false };
    }
    logger.info(`${config.entityLabelCapitalized} officialMountPointId points to a missing mount point; will heal`, {
      [config.entityIdLogKey]: entityId,
      staleMountPointId: entity.officialMountPointId,
    });
  }

  const desiredName = nameOfNewStore(config.storeNameFor, entityName);

  // 2. Adopt an existing store if the owner's rule finds one.
  const adoptable = await withStrictRepositoryFailures(() => config.findAdoptable(entityId, desiredName));
  if (adoptable) {
    // FK write that must not re-read the store overlay: on the create path the
    // adopted store may have no properties.json yet. See setOfficialMountPointId.
    await config.setOfficialMountPointId(entityId, adoptable.id);
    logger.info(`Adopted an existing store as ${config.entityLabel} official`, {
      [config.entityIdLogKey]: entityId,
      mountPointId: adoptable.id,
      storeName: adoptable.name,
    });
    return { mountPointId: adoptable.id, created: false, adopted: true };
  }

  // 3. Create a fresh store and link it. A damaged store has its name like any other.
  const taken = new Set((await repos.docMountPoints.readStoreColumns()).map(mp => mp.name));
  const finalName = nextUniqueMountPointName(taken, desiredName);

  const mountPoint = await repos.docMountPoints.create({
    name: finalName,
    basePath: '',
    mountType: 'database',
    storeType: config.storeShape.storeType,
    includePatterns: config.storeShape.includePatterns,
    excludePatterns: ['.git', 'node_modules', '.obsidian', '.trash'],
    enabled: true,
    lastScannedAt: null,
    scanStatus: 'idle',
    lastScanError: null,
    conversionStatus: 'idle',
    conversionError: null,
    fileCount: 0,
    chunkCount: 0,
    totalSizeBytes: 0,
  });

  onMade?.({ id: mountPoint.id, name: finalName });

  await config.afterCreate?.(mountPoint.id);
  await config.link?.(entityId, mountPoint.id);
  // Raw FK write — `create()` populates the store files (properties.json et al.)
  // only AFTER this returns, so the overlay-applying `update()` would throw
  // *StoreUnavailableError on its closing re-read. See setOfficialMountPointId.
  await config.setOfficialMountPointId(entityId, mountPoint.id);

  logger.info(`Created ${config.entityLabel}-official document store`, {
    [config.entityIdLogKey]: entityId,
    mountPointId: mountPoint.id,
    storeName: finalName,
  });

  return { mountPointId: mountPoint.id, created: true };
}
