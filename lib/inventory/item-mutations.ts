/**
 * Inventory mutations — the one way an Inventory object is created, edited,
 * instantiated, detached, copied, filed, archived or deleted. The routes call
 * these (and the tools spec will), so the shape rules, the `canCopy` and
 * archetype guards and the SVG sanitiser live once:
 *
 *   - a kit's members must resolve in the writer's pool to an item or an
 *     archetype, never a kit (`KIT_NESTING`);
 *   - `instantiate` writes `{ id, parentId, ...overrides }` and nothing else,
 *     so the instance inherits every field it does not override;
 *   - an instance's edit stores only the keys patched; `clearOverrides`
 *     removes keys (a JSON PUT cannot say "remove");
 *   - `detach` bakes the resolved values in and nulls `parentId`;
 *     a forced delete does it for every instance, refusing when an archived
 *     character holds one (`ARCHIVED_DEPENDENTS`);
 *   - an archetype with dependents is deleted only with `force`,, its
 *     instances baked first (they are linked again when it then stays),
 *     and a deleted kit member is dropped from the kits of its tier;
 *   - `canCopy: false` refuses every copy (`NOT_COPYABLE`); move and
 *     instantiate stay allowed;
 *   - every create, edit, archive, restore, delete and copy goes through the
 *     title lint (`title-lint.ts`) with the record before and after: no title
 *     may enter that shadows a kind name or a live gate key (`TITLE_SHADOW`),
 *     a lint that cannot read its pools refuses an entering title
 *     (`TITLE_CHECK_UNAVAILABLE`), and a title that leaves while a gate keys
 *     on it rings a row. A transfer (`preserve`) is a move, not a create, and
 *     an instance with no title of its own inherits one already linted.
 *
 * Every mutation logs at `debug`; refusals at `info` with the code.
 *
 * Server-only.
 *
 * @module lib/inventory/item-mutations
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import {
  INVENTORY_INHERITABLE_FIELDS,
  inventoryShapeIssues,
  type InventoryCreateBody,
  type InventoryInheritableField,
  type InventoryRecord,
  type InventoryUpdateBody,
  type ResolvedInventoryItem,
} from '@/lib/schemas/inventory.types';
import { getErrorMessage } from '@/lib/error-utils';
import { StoppedPartWayError } from '@/lib/mount-index/file-op-error';
import { ItemChangedMeanwhileError } from '@/lib/mount-index/item-refusals';
import { archivedPatch, nextCopyTitle } from '@/lib/mount-index/item-rules';
import {
  INVENTORY_FOLDER_RULES,
  InventoryFolderPathError,
  InventoryItemNotInLocationError,
  isSameFolder,
} from '@/lib/inventory/folders';
import {
  moveItemsToFolderIn,
  type ItemFolderKind,
} from '@/lib/mount-index/item-folder-location';
import { findDependents, findRecordsAnywhere, type InventoryDependent } from '@/lib/inventory/dependents';
import {
  InventoryArchetypeInUseError,
  InventoryArchivedDependentsError,
  InventoryInvalidParentError,
  InventoryKitNestingError,
  InventoryNotCopyableError,
  InventoryRefusal,
  InventoryShapeError,
} from '@/lib/inventory/errors';
import { runSerialized } from '@/lib/mount-index/item-folder-ops';
import { resolveInventoryMount, sameInventoryContent } from '@/lib/inventory/vault-writes';
import { inventoryLocationForMount, type InventoryLocation } from '@/lib/inventory/location';
import { loadPoolForLocation, type InventoryPool } from '@/lib/inventory/pool';
import { resolveItem, withInventoryDefaults } from '@/lib/inventory/resolve';
import { sanitizeGlyphSvgForWrite } from '@/lib/glyph/write';
import { cleanupInventoryItemImages } from '@/lib/inventory/item-images';
import {
  lintInventoryTitle,
  writeTitleLintRows,
  type TitleLintOptions,
  type TitleLintRequest,
} from '@/lib/inventory/title-lint';

type Repos = Pick<RepositoryContainer, 'characters' | 'chats'>;

/** Log a refusal at `info` and throw it. */
function refuse(error: InventoryRefusal, meta: Record<string, unknown>): never {
  logger.info('[InventoryMutations] Refused', { code: error.code, message: error.message, ...meta, context: 'inventory' });
  throw error;
}

/**
 * Lint a write's title change (`title-lint.ts`), run the write, and ring the
 * verdict's rows once it has landed. `request: null` skips the lint (a
 * transfer's `preserve`, an instance inheriting a title already linted).
 */
async function lintedWrite<T extends { id: string } | null>(
  repos: Repos,
  location: InventoryLocation,
  request: TitleLintRequest | null,
  write: () => Promise<T>,
  opts?: TitleLintOptions,
): Promise<T> {
  const verdict = request ? await lintInventoryTitle(repos, location, request, opts) : null;
  const written = await write();
  if (verdict && written) writeTitleLintRows(verdict, written.id, location);
  return written;
}

/** A folder path as an operator sends it, slashes trimmed (the location normalises the rest). */
function logOp(op: string, location: InventoryLocation, meta: Record<string, unknown>): void {
  logger.debug(`[InventoryMutations] ${op}`, {
    op,
    scope: location.scope,
    mountPointId: location.mountPointId,
    ...meta,
    context: 'inventory',
  });
}

/**
 * Check a kit's members against the pool the kit is written in: each must
 * resolve to an item or an archetype. Missing ones are a 400, kits a 409.
 * `allowMissing` excuses a member the pool cannot see but the kit may still
 * reach in context (a project object named by a character's kit).
 */
export function assertKitMembers(
  pool: InventoryPool,
  itemIds: readonly string[],
  meta: Record<string, unknown>,
  allowMissing: ReadonlySet<string> = new Set(),
): void {
  const missing: string[] = [];
  const kits: string[] = [];
  for (const id of itemIds) {
    const member = pool.get(id);
    if (!member) {
      if (!allowMissing.has(id)) missing.push(id);
    }
    else if (member.kind === 'kit') kits.push(id);
  }
  if (kits.length > 0) refuse(new InventoryKitNestingError(kits), meta);
  if (missing.length > 0) {
    refuse(new InventoryShapeError(`Kit members not reachable from this tier: ${missing.join(', ')}`, { missing }), meta);
  }
}

function assertShape(record: Partial<InventoryRecord>, meta: Record<string, unknown>): void {
  const issues = inventoryShapeIssues(record);
  if (issues.length > 0) refuse(new InventoryShapeError(issues.join('; '), { issues }), meta);
}

// ============================================================================
// Create
// ============================================================================

export interface CreateInventoryItemOptions {
  /** Keep an existing object's identity and history (transfers). */
  preserve?: Pick<InventoryRecord, 'id' | 'createdAt' | 'updatedAt'> &
    Partial<Pick<InventoryRecord, 'archivedAt' | 'imageFileId'>>;
  /** A pool already loaded for the location (a kit's member check). */
  pool?: InventoryPool;
}

/** Create a standalone object, archetype or kit at a location. */
export async function createInventoryItem(
  repos: Repos,
  location: InventoryLocation,
  body: InventoryCreateBody,
  opts: CreateInventoryItemOptions = {},
): Promise<InventoryRecord> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, op: 'create' };
  const { folder, ...fields } = body;
  assertShape(fields, meta);
  if (fields.parentId) refuse(new InventoryInvalidParentError('Create an instance with instantiate'), meta);
  const itemIds = Array.from(new Set(fields.itemIds ?? []));
  const pool = fields.kind === 'kit' ? (opts.pool ?? (await loadPoolForLocation(repos, location))) : opts.pool;
  if (fields.kind === 'kit') assertKitMembers(pool as InventoryPool, itemIds, meta);
  const now = new Date().toISOString();
  const record: InventoryRecord = {
    ...withInventoryDefaults({
      ...fields,
      id: opts.preserve?.id ?? randomUUID(),
      createdAt: opts.preserve?.createdAt ?? now,
      updatedAt: opts.preserve?.updatedAt ?? now,
      folder: '',
    }),
    itemIds,
    svg: sanitizeGlyphSvgForWrite(fields.svg, { surface: 'inventory', id: opts.preserve?.id ?? null }) ?? null,
    archivedAt: opts.preserve?.archivedAt ?? null,
    imageFileId: opts.preserve?.imageFileId ?? null,
    folder: folder ? await location.resolveFolder(folder) : '',
  };
  const stored = await lintedWrite(
    repos,
    location,
    opts.preserve ? null : { door: 'create', before: null, after: record },
    () => location.create(record),
    { pool },
  );
  logOp('Created object', location, { itemId: stored.id, kind: stored.kind, isArchetype: stored.isArchetype, folder: stored.folder });
  return stored;
}

// ============================================================================
// Instantiate
// ============================================================================

export interface InstantiateOptions {
  folder?: string;
  overrides?: Partial<Pick<InventoryRecord, InventoryInheritableField>>;
  /** The destination's pool, when the caller already has it. */
  pool?: InventoryPool;
}

/**
 * Make an instance of an archetype at a location. The archetype must be an
 * archetype and reachable from the destination. Instantiating is not
 * copying: `canCopy` does not apply. Returns the record and its resolution.
 */
export async function instantiate(
  repos: Repos,
  location: InventoryLocation,
  archetypeId: string,
  opts: InstantiateOptions = {},
): Promise<{ record: InventoryRecord; item: ResolvedInventoryItem }> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, archetypeId, op: 'instantiate' };
  const pool = opts.pool ?? (await loadPoolForLocation(repos, location));
  const archetype = pool.get(archetypeId);
  if (!archetype || !archetype.isArchetype) {
    refuse(new InventoryInvalidParentError('The parent must be an archetype this tier can reach', { archetypeId }), meta);
  }
  if (archetype.archivedAt) {
    refuse(new InventoryInvalidParentError('An archived archetype cannot be instantiated', { archetypeId }), meta);
  }
  const overrides: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(opts.overrides ?? {})) {
    if ((INVENTORY_INHERITABLE_FIELDS as readonly string[]).includes(key) && value !== undefined) overrides[key] = value;
  }
  if ('svg' in overrides) overrides.svg = sanitizeGlyphSvgForWrite(overrides.svg as string | null, { surface: 'inventory', id: archetypeId });
  const now = new Date().toISOString();
  const record: InventoryRecord = {
    id: randomUUID(),
    parentId: archetypeId,
    ...overrides,
    createdAt: now,
    updatedAt: now,
    folder: opts.folder ? await location.resolveFolder(opts.folder) : '',
    // The file is named after the archetype until the instance has a title of its own.
    fileStem: archetype.title || archetype.name || undefined,
  };
  // Only a title of the instance's own is new; an inherited one was linted on the archetype.
  const ownTitle = typeof overrides.title === 'string' && overrides.title.trim() !== '';
  const stored = await lintedWrite(
    repos,
    location,
    ownTitle ? { door: 'create', before: null, after: record } : null,
    () => location.create(record),
    { pool },
  );
  const item = resolveItem(stored, (id) => (id === archetypeId ? archetype : pool.get(id)));
  logOp('Instantiated archetype', location, { itemId: stored.id, archetypeId, overrides: Object.keys(overrides) });
  return { record: stored, item };
}

// ============================================================================
// Update / clear overrides / archive
// ============================================================================

/**
 * Patch a record at its location. An instance stores only the keys patched.
 * Turning an archetype with dependents into an item is `ARCHETYPE_IN_USE`;
 * making an instance or a kit an archetype is `INVALID_PARENT`. A kit's
 * members are checked against the same pool its creation was (`context` names
 * the project a character's kit may borrow from).
 */
export async function updateInventoryItem(
  repos: Repos,
  location: InventoryLocation,
  current: InventoryRecord,
  body: InventoryUpdateBody,
  context: { projectId?: string | null; chatId?: string | null } = {},
): Promise<InventoryRecord | null> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, itemId: current.id, op: 'update' };
  const { archived, folder, ...fields } = body;
  const patch: Partial<InventoryRecord> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) (patch as Record<string, unknown>)[key] = value;
  }

  if (current.parentId) {
    if (patch.isArchetype) refuse(new InventoryInvalidParentError('An instance cannot be an archetype'), meta);
    if (patch.kind === 'kit' || (patch.itemIds && patch.itemIds.length > 0)) {
      refuse(new InventoryShapeError('An instance is an item, never a kit'), meta);
    }
    delete patch.kind;
    delete patch.isArchetype;
    delete patch.itemIds;
  } else {
    const nextKind = patch.kind ?? current.kind ?? 'item';
    if (patch.isArchetype === true && !current.isArchetype && nextKind === 'kit') {
      refuse(new InventoryInvalidParentError('A kit cannot be an archetype'), meta);
    }
    if (patch.isArchetype === false && current.isArchetype) {
      const dependents = await findDependents(current.id);
      if (dependents.length > 0) refuse(new InventoryArchetypeInUseError(dependents.length, holdersOf(dependents)), meta);
    }
    if (patch.kind === 'kit' && current.isArchetype && patch.isArchetype !== false) {
      refuse(new InventoryInvalidParentError('An archetype cannot be a kit'), meta);
    }
    assertShape({ ...current, ...patch }, meta);
    if (nextKind === 'kit' && patch.itemIds !== undefined) {
      patch.itemIds = Array.from(new Set(patch.itemIds));
      assertKitMembers(await loadPoolForLocation(repos, location, context), patch.itemIds, meta);
    }
  }

  if (patch.svg !== undefined) patch.svg = sanitizeGlyphSvgForWrite(patch.svg, { surface: 'inventory', id: current.id });
  if (folder !== undefined && !isSameFolder(folder, current.folder)) patch.folder = await location.resolveFolder(folder);
  if (archived !== undefined) {
    const stamp = archivedPatch(current.archivedAt, archived, new Date().toISOString());
    if (stamp) patch.archivedAt = stamp.archivedAt;
  }

  const updated = await lintedWrite(
    repos,
    location,
    { door: 'update', before: current, after: { ...current, ...patch } },
    () => location.update(current.id, patch),
    { context },
  );
  logOp('Updated object', location, { itemId: current.id, fields: Object.keys(patch), found: updated !== null });
  return updated;
}

/** Remove an instance's overrides so those fields inherit again. */
export async function clearOverrides(
  location: InventoryLocation,
  current: InventoryRecord,
  fields: readonly InventoryInheritableField[],
): Promise<InventoryRecord | null> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, itemId: current.id, op: 'clear-override' };
  if (!current.parentId) refuse(new InventoryInvalidParentError('Only an instance inherits; this object has no archetype'), meta);
  // Clearing a title override hands the instance its archetype's title: an entering title like any other.
  const after: Record<string, unknown> = { ...current };
  for (const field of fields) delete after[field];
  const updated = await lintedWrite(
    getRepositories(),
    location,
    { door: 'update', before: current, after: after as InventoryRecord },
    () => location.update(current.id, {}, fields),
  );
  logOp('Cleared overrides', location, { itemId: current.id, fields });
  return updated;
}

/** Archive (or restore) an object. Idempotent. */
export async function setInventoryItemArchived(
  location: InventoryLocation,
  current: InventoryRecord,
  archived: boolean,
): Promise<{ item: InventoryRecord | null; changed: boolean }> {
  const stamp = archivedPatch(current.archivedAt, archived, new Date().toISOString());
  if (!stamp) return { item: current, changed: false };
  // Archiving takes a title out of the pool (the bell); restoring brings it back (the lint).
  const item = await lintedWrite(
    getRepositories(),
    location,
    { door: 'archive', before: current, after: { ...current, ...stamp } },
    () => location.update(current.id, stamp),
  );
  logOp('Archive state changed', location, { itemId: current.id, archivedAt: stamp.archivedAt });
  return { item, changed: item !== null };
}

// ============================================================================
// Detach
// ============================================================================

/** The fields a bake writes: the resolved values, the parent's picture left behind. */
function bakedFields(record: InventoryRecord, resolved: ResolvedInventoryItem): Partial<InventoryRecord> {
  const baked: Record<string, unknown> = { parentId: null, kind: 'item', isArchetype: false, itemIds: [] };
  const source = resolved as unknown as Record<string, unknown>;
  for (const field of INVENTORY_INHERITABLE_FIELDS) {
    if (field === 'imageFileId') continue;
    baked[field] = source[field];
  }
  // A picture is kept only when it is the instance's own; the archetype's
  // pictures belong to the archetype (and go with it).
  baked.imageFileId = record.imageFileId ?? null;
  return baked as Partial<InventoryRecord>;
}

/** Break an instance's tie to its archetype, baking the resolved values in. */
export async function detach(
  repos: Repos,
  location: InventoryLocation,
  current: InventoryRecord,
  pool?: InventoryPool,
): Promise<InventoryRecord | null> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, itemId: current.id, op: 'detach' };
  if (!current.parentId) refuse(new InventoryInvalidParentError('This object has no archetype to detach from'), meta);
  const lookupPool = pool ?? (await loadPoolForLocation(repos, location));
  const resolved = lookupPool.resolve(current);
  const updated = await location.update(current.id, bakedFields(current, resolved));
  logOp('Detached instance', location, { itemId: current.id, parentId: current.parentId, parentMissing: resolved.parentMissing });
  return updated;
}

function holdersOf(dependents: readonly InventoryDependent[]) {
  const seen = new Map<string, { scope: string; ownerId: string | null; ownerName: string | null }>();
  for (const d of dependents) {
    const key = `${d.scope}:${d.ownerId ?? d.mountPointId}`;
    if (!seen.has(key)) seen.set(key, { scope: d.scope, ownerId: d.ownerId, ownerName: d.ownerName });
  }
  return Array.from(seen.values());
}

/**
 * The location a dependent lives in, addressed by its mount; a store no tier
 * owns is written as a shared one. A character's vault resolves through the
 * tombstone-checked mount resolver, and null (no linked vault any more) means
 * the dependent cannot be written and is skipped.
 */
async function dependentLocation(dependent: InventoryDependent): Promise<InventoryLocation | null> {
  const scope = dependent.scope === 'unknown' ? 'project' : dependent.scope;
  const origin = { scope, id: dependent.ownerId, name: dependent.ownerName ?? '' };
  if (scope === 'character') {
    const mount = await resolveInventoryMount(dependent.ownerId);
    return mount ? inventoryLocationForMount(mount, dependent.ownerId, origin) : null;
  }
  return inventoryLocationForMount({ mountPointId: dependent.mountPointId, scope, characterId: null }, dependent.ownerId, origin);
}

/** The instances of an archetype in one mount, and where to write them. */
interface DetachTarget {
  mountPointId: string;
  group: InventoryDependent[];
  location: InventoryLocation;
}

/**
 * Where these instances of an archetype are written when they are detached;
 * changes nothing. Refused (`ARCHIVED_DEPENDENTS`) when any lives in an archived
 * character's vault, and for a store that takes no write.
 */
async function planDetachAll(archetypeId: string, dependents: readonly InventoryDependent[]): Promise<DetachTarget[]> {
  const meta = { itemId: archetypeId, op: 'detach-all' };
  const archived = dependents.filter((d) => d.ownerArchived);
  if (archived.length > 0) {
    const characters = Array.from(new Map(archived.map((d) => [d.ownerId, { id: d.ownerId, name: d.ownerName }])).values());
    refuse(new InventoryArchivedDependentsError(characters), meta);
  }

  const byMount = new Map<string, InventoryDependent[]>();
  for (const d of dependents) byMount.set(d.mountPointId, [...(byMount.get(d.mountPointId) ?? []), d]);

  // Every mount is resolved before any is written, so a dependent that cannot
  // be reached is skipped rather than failing the bake halfway.
  const targets: DetachTarget[] = [];
  for (const [mountPointId, group] of byMount) {
    const location = await dependentLocation(group[0]);
    if (location) targets.push({ mountPointId, group, location });
    else logger.warn('[InventoryMutations] Skipped instances whose vault is no longer linked', {
      op: 'detach-all',
      mountPointId,
      itemId: archetypeId,
      ownerId: group[0].ownerId,
      count: group.length,
      context: 'inventory',
    });
  }

  // And every mount is asked for its instances' files, so that a store that
  // takes no write refuses the bake whole.
  for (const { group, location } of targets) await location.writableMountPointId(group.map((d) => d.id));
  return targets;
}

/** An instance as it was before its bake, and as the bake wrote it. */
interface BakedInstance {
  location: InventoryLocation;
  before: InventoryRecord;
  after: InventoryRecord;
}

/**
 * Bake every instance of an archetype, one write per mount, from the archetype its
 * caller holds. Each is noted in `baked` as its write is planned, inside the
 * folder's write chain, so that {@link relink} can undo a bake that stops part-way.
 */
async function bakeInstances(archetype: InventoryRecord, targets: readonly DetachTarget[], baked: BakedInstance[]): Promise<void> {
  for (const { mountPointId, location } of targets) {
    const written = await location.updateMany((records) => records
      .filter((record) => record.parentId === archetype.id)
      .map((before) => {
        const patch = bakedFields(before, resolveItem(before, (id) => (id === archetype.id ? archetype : undefined)));
        baked.push({ location, before, after: { ...before, ...patch } });
        return { id: before.id, patch };
      }));
    logger.debug('[InventoryMutations] Baked instances in one mount', {
      op: 'detach-all',
      mountPointId,
      scope: location.scope,
      itemId: archetype.id,
      count: written.length,
      context: 'inventory',
    });
  }
}

/** What became of the instances of an archetype whose delete did not go through. */
interface Relinked {
  /** Whether the archetype is in some store: null when it could not be looked for. */
  there: boolean | null;
  /** Detached, with every detail. */
  detached: BakedInstance[];
  /** Tied to an archetype that has gone, without the details they took from it. */
  bare: BakedInstance[];
}

const keyed = (record: InventoryRecord) => record as unknown as Record<string, unknown>;

/** What turns `from` into `to`, the file name of an object that has no name of its own included. */
function changeInto(from: InventoryRecord, to: InventoryRecord) {
  const changed = Array.from(new Set([...Object.keys(from), ...Object.keys(to)])).filter((key) => keyed(from)[key] !== keyed(to)[key]);
  return {
    id: to.id,
    patch: {
      ...Object.fromEntries(changed.filter((key) => keyed(to)[key] !== undefined).map((key) => [key, keyed(to)[key]])),
      fileStem: to.fileStem,
    } as Partial<InventoryRecord>,
    remove: changed.filter((key) => keyed(to)[key] === undefined),
  };
}

/** Write each instance that still says what it says at `from` as it was at `to`. Logs a mount that could not be written; never throws. */
async function turnBack(baked: readonly BakedInstance[], from: 'before' | 'after', to: 'before' | 'after', meta: Record<string, unknown>): Promise<void> {
  for (const location of new Set(baked.map((instance) => instance.location))) {
    const here = baked.filter((instance) => instance.location === location);
    try {
      await location.updateMany((records) => {
        const now = new Map(records.map((record) => [record.id, record]));
        return here
          .filter((instance) => now.has(instance.before.id) && sameInventoryContent(now.get(instance.before.id) as InventoryRecord, instance[from]))
          .map((instance) => changeInto(instance[from], instance[to]));
      });
    } catch (error) {
      logger.error('[InventoryMutations] Could not write the instances of an archetype in one mount', {
        ...meta, to, mountPointId: location.mountPointId, count: here.length, error: getErrorMessage(error),
      });
    }
  }
}

/** The parent each instance names now; an instance whose store could not be read is absent. */
async function parentsNow(baked: readonly BakedInstance[], meta: Record<string, unknown>): Promise<Map<string, string | null>> {
  const parents = new Map<string, string | null>();
  for (const location of new Set(baked.map((instance) => instance.location))) {
    try {
      for (const record of await location.readItems(true)) parents.set(record.id, record.parentId ?? null);
    } catch (error) {
      logger.error('[InventoryMutations] Could not read back the instances of an archetype', { ...meta, mountPointId: location.mountPointId, error: getErrorMessage(error) });
    }
  }
  return parents;
}

/**
 * Undo a bake whose archetype was not deleted: each instance that is as the bake
 * left it is written as it was before. One edited since keeps what it has. Nothing
 * is linked to an archetype that is in no store, since the baked text would be lost;
 * and the archetype is looked for again once the links are written, so that when it
 * went in between, the text is put back. Never throws.
 */
async function relink(archetypeId: string, baked: readonly BakedInstance[]): Promise<Relinked> {
  const meta = { op: 'relink', itemId: archetypeId, context: 'inventory' };
  const look = async (): Promise<boolean | null> => {
    try {
      return (await findRecordsAnywhere([archetypeId])).has(archetypeId);
    } catch (error) {
      logger.error('[InventoryMutations] Could not look for an archetype', { ...meta, error: getErrorMessage(error) });
      return null;
    }
  };

  let there = await look();
  if (there) {
    await turnBack(baked, 'after', 'before', meta);
    there = await look();
    // Gone, or nobody can say: detached and whole is the state that loses nothing.
    if (!there) await turnBack(baked, 'before', 'after', meta);
  }
  const parents = await parentsNow(baked, meta);
  const linked = baked.filter(({ before }) => parents.get(before.id) === archetypeId);
  const detached = baked.filter(({ before }) => parents.get(before.id) !== archetypeId);
  logger.info('[InventoryMutations] Settled the instances of an archetype that this delete did not remove', {
    ...meta, there, baked: baked.length, linked: linked.length, detached: detached.length,
  });
  return { there, detached, bare: there ? [] : linked };
}

/** Which instances, by title and holder, up to five. */
function namesOf(instances: readonly BakedInstance[]): string {
  const shown = instances.slice(0, 5).map(({ after, location }) => `"${after.title || after.name}" in ${location.origin.name}`);
  if (instances.length > shown.length) shown.push(`${instances.length - shown.length} more`);
  return shown.join(', ');
}

/** The error to answer when a delete whose instances were baked did not go through: `cause` when they are all as they were, else with what is there now. */
function refusalOf(cause: unknown, { there, detached, bare }: Relinked): unknown {
  if (bare.length > 0) {
    const what = `${there === null ? 'The archetype could not be looked for' : 'The archetype has gone'}, and the details that ${bare.length === 1 ? 'one object' : `${bare.length} objects`} took from it could not be saved`;
    return new StoppedPartWayError(cause, `${what}: ${namesOf(bare)}.`, `${what}. Do not try again in this turn; its owner can see to it.`);
  }
  if (detached.length === 0) return cause;
  const one = detached.length === 1;
  const state = there ? 'The archetype was not deleted' : 'It could not be seen whether the archetype is still there';
  return new StoppedPartWayError(
    cause,
    `${state}, but ${one ? 'one of its instances is' : 'some of its instances are'} detached from it now, with every detail kept: ${namesOf(detached)}.`,
    `${state}, but ${detached.length} of its instances ${one ? 'is' : 'are'} detached from it now, with every detail kept. Do not try again in this turn; its owner can see to it.`,
  );
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Delete an object. Its file goes first, and its kits are changed only after: a
 * deleted object is dropped from every kit in the same tier that named it (a kit
 * never empties: its last member stays named and is skipped at equip time). Its
 * pictures go last. Chats' equipped sets are not scrubbed — the reader
 * drops the id and the next equip write prunes it.
 *
 * An archetype with dependents needs `force`; without it, `ARCHETYPE_IN_USE`. Its
 * instances are the one thing changed before its file goes: they take their text
 * from it, so each is baked first, and a stop in between costs links and no text.
 * The delete is refused when the archetype is not the one they were baked from. When
 * it stays, for that or any other reason, they are linked to it again
 * ({@link relink}), and the error names those that could not be.
 *
 * Deletes of one object run one at a time, whole: while its instances are baked an
 * archetype has none, so a second delete would find nothing in its way.
 */
export function deleteInventoryItem(
  repos: RepositoryContainer,
  location: InventoryLocation,
  current: InventoryRecord,
  opts: { force?: boolean } = {},
): Promise<{ deleted: boolean; detached: number }> {
  return runSerialized(`inventory-delete:${current.id}`, () => deleteHoldingLock(repos, location, current, opts));
}

async function deleteHoldingLock(
  repos: RepositoryContainer,
  location: InventoryLocation,
  current: InventoryRecord,
  opts: { force?: boolean },
): Promise<{ deleted: boolean; detached: number }> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, itemId: current.id, op: 'delete' };
  const droppedFromKits = (remaining: readonly InventoryRecord[]) => remaining
    .filter((record) => record.kind === 'kit' && (record.itemIds ?? []).includes(current.id) && (record.itemIds ?? []).length > 1)
    .map((kit) => ({ id: kit.id, patch: { itemIds: (kit.itemIds ?? []).filter((id) => id !== current.id) } }));
  // Refuse a tombstone, or a kit that could not be saved, before anything else is touched.
  await location.assertDeletable([current.id], droppedFromKits);

  const dependents = current.isArchetype ? await findDependents(current.id) : [];
  const inUse = dependents.length > 0;
  if (inUse && !opts.force) refuse(new InventoryArchetypeInUseError(dependents.length, holdersOf(dependents)), meta);
  const targets = inUse ? await planDetachAll(current.id, dependents) : [];

  const verdict = await lintInventoryTitle(repos, location, { door: 'delete', before: current, after: null });
  const baked: BakedInstance[] = [];
  /** Inside the delete's write chain: the instances have the archetype's text as it was read. */
  const asBaked = (records: readonly InventoryRecord[]): void => {
    const now = records.find((record) => record.id === current.id);
    if (now && !sameInventoryContent(now, current)) {
      logger.info('[InventoryMutations] Delete refused: the archetype was edited after its instances were baked', { ...meta, context: 'inventory' });
      throw new ItemChangedMeanwhileError([current.id], 'archetype', 'delete');
    }
  };
  /**
   * Refused, or not at this location any more. An archetype that is still somewhere
   * gets its instances back; one that has gone by another hand leaves nothing to refuse.
   */
  const notDeleted = async (cause: unknown): Promise<{ deleted: false; detached: number }> => {
    const left = baked.length > 0 ? await relink(current.id, baked) : { there: null, detached: [], bare: [] };
    if (left.bare.length > 0 || (cause && left.there !== false)) throw refusalOf(cause, left);
    logOp('Object not deleted', location, { itemId: current.id, detached: left.detached.length, cause: cause ? getErrorMessage(cause) : null });
    return { deleted: false, detached: left.detached.length };
  };
  let deleted: string[];
  try {
    await bakeInstances(current, targets, baked);
    deleted = await location.delete([current.id], { followOn: droppedFromKits, ...(inUse && { guard: asBaked }) });
  } catch (error) {
    return await notDeleted(error);
  }
  if (deleted.length === 0) return notDeleted(null);

  writeTitleLintRows(verdict, current.id, location);
  await cleanupInventoryItemImages(repos, current.id, '[InventoryMutations]', meta);
  logOp('Deleted object', location, { itemId: current.id, forced: !!opts.force, detached: baked.length });
  return { deleted: true, detached: baked.length };
}

// ============================================================================
// Copies and filing
// ============================================================================

/** Refuse a copy of any object whose resolved `canCopy` is false. */
export function assertCopyable(items: readonly Pick<ResolvedInventoryItem, 'id' | 'canCopy'>[], meta: Record<string, unknown> = {}): void {
  const blocked = items.filter((item) => !item.canCopy).map((item) => item.id);
  if (blocked.length > 0) refuse(new InventoryNotCopyableError(blocked), meta);
}

/**
 * The record a copy writes: a new id and timestamps, nothing archived, and none
 * of the source's own pictures. An instance's copy leaves `imageFileId` off, so
 * it shows its archetype's picture (a stored `null` is an override that says
 * "no picture"); a standalone copy stores `null`.
 */
function copyRecord(source: InventoryRecord, folder: string, title?: string | null): InventoryRecord {
  const now = new Date().toISOString();
  const { imageFileId: _sourcePicture, ...rest } = source;
  return {
    ...rest,
    id: randomUUID(),
    folder,
    ...(title !== undefined && { title }),
    archivedAt: null,
    ...(!source.parentId && { imageFileId: null }),
    createdAt: now,
    updatedAt: now,
  };
}

/** Duplicate one object beside itself, titled `(copy)`; refused when not copyable. */
export async function duplicateInventoryItem(
  repos: Repos,
  location: InventoryLocation,
  current: InventoryRecord,
): Promise<InventoryRecord> {
  const pool = await loadPoolForLocation(repos, location);
  const resolved = pool.resolve(current);
  assertCopyable([resolved], { itemId: current.id, op: 'duplicate' });
  const titles = (await location.readItems(true)).map((r) => r.title || r.name || '').filter(Boolean);
  const copy = copyRecord(current, current.folder ?? '', nextCopyTitle(resolved.title || resolved.name, titles));
  const stored = await lintedWrite(repos, location, { door: 'create', before: null, after: copy }, () => location.create(copy), { pool });
  logOp('Duplicated object', location, { itemId: current.id, copyId: stored.id, inheritsPicture: !!stored.parentId });
  return stored;
}

/** File several objects of this location into one folder (one projection). */
export function moveInventoryItemsToFolder(
  location: InventoryLocation,
  itemIds: readonly string[],
  folder: string,
): Promise<InventoryRecord[]> {
  return moveItemsToFolderIn(INVENTORY_FOLDER_KIND, location, itemIds, folder);
}

/** Copy several objects of this location into one folder; any not copyable refuses the batch. */
export async function copyInventoryItemsToFolder(
  repos: Repos,
  location: InventoryLocation,
  itemIds: readonly string[],
  folder: string,
): Promise<InventoryRecord[]> {
  const target = await location.resolveFolder(folder);
  const records = new Map((await location.readItems(true)).map((r) => [r.id, r]));
  const uniqueIds = Array.from(new Set(itemIds));
  const missing = uniqueIds.filter((id) => !records.has(id));
  if (missing.length > 0) throw new InventoryItemNotInLocationError(missing);
  const pool = await loadPoolForLocation(repos, location);
  const sources = uniqueIds.map((id) => records.get(id) as InventoryRecord);
  assertCopyable(sources.map((r) => pool.resolve(r)), { op: 'copy-items', folder: target });
  const copies: InventoryRecord[] = [];
  for (const source of sources) {
    // A copy keeps its source's title: a second object answering to it, linted as it enters.
    const copy = copyRecord(source, target);
    copies.push(await lintedWrite(repos, location, { door: 'create', before: null, after: copy }, () => location.create(copy), { pool }));
  }
  logOp('Copied objects to folder', location, { folder: target, count: copies.length, inheritingPicture: copies.filter((copy) => copy.parentId).length });
  return copies;
}

// ============================================================================
// Folders — the operator's filing under `Inventory/`
// ============================================================================

/** The Inventory's folder kind: its rules and its path error. */
export const INVENTORY_FOLDER_KIND: ItemFolderKind = {
  rules: INVENTORY_FOLDER_RULES,
  pathError: (message) => new InventoryFolderPathError(message),
};
