/**
 * Inventory Pool — everything one character can reach, read once per request.
 *
 * The four tiers in precedence order, **character > group > project >
 * general**: the character's own vault, the stores of every group the
 * character belongs to, the chat's (or a given project's) project stores, and
 * Quilltap General. Archived objects are dropped per tier *before* shadowing,
 * so an archived personal copy never hides a shared one. Every lookup outside
 * the writer is a walk over this.
 *
 * An archetype may live in a tier this pool cannot see (a character's
 * instance of a project archetype, read outside that project). Those parents
 * are fetched instance-wide in one extra read, so an instance resolves
 * wherever it is looked at; only a parent that exists nowhere resolves as
 * `parentMissing`.
 *
 * The pool itself is never roster-gated: what a closed project shelf hides
 * from a character's own reach is filtered by its readers
 * (`lib/inventory/roster-gate.ts`), so the carried set is never rewritten
 * without an object the operator handed over.
 *
 * Server-only.
 *
 * @module lib/inventory/pool
 */

import { logger } from '@/lib/logger';
import { groupMountsFor, groupOriginMap } from '@/lib/mount-index/reach';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { readInventoryRecords } from '@/lib/inventory/vault-readers';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { InventoryOrigin, InventoryRecord, ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { findRecordsAnywhere } from '@/lib/inventory/dependents';
import { CHAT_PROJECT_UNREAD, generalTierMounts, readTierRow, readTiers, shadowLayers, type TierSpec, type UnreadMount } from '@/lib/mount-index/item-tiers';
import { GENERAL_INVENTORY_ORIGIN, type InventoryLocation } from '@/lib/inventory/location';
import { resolveItem, type InventoryRecordWithOrigin } from '@/lib/inventory/resolve';
import { getErrorMessage } from '@/lib/error-utils';

export interface InventoryTierMounts {
  groupMountPointIds: string[];
  projectMountPointIds: string[];
}

/** A tier mount the pool could not read, and why. Fail-soft readers skip it; the title lint and equip refuse to guess on it. */
export type UnreadInventoryMount = UnreadMount;

export interface InventoryPool {
  /** The character whose reach this is; null for a shared tier's pool. */
  characterId: string | null;
  tiers: InventoryTierMounts;
  /** Every mount this pool read (or tried to), so an empty pool still says where it looked. */
  consultedMounts: readonly string[];
  /** Mounts whose records are missing from this pool because the read failed. */
  unreadMounts: readonly UnreadInventoryMount[];
  /** Every reachable record, archived included, shadowed by precedence. */
  byId: ReadonlyMap<string, InventoryRecordWithOrigin>;
  /** The holder's own tier's records (archived included). */
  own: readonly InventoryRecordWithOrigin[];
  /** Records with archived ones dropped per tier before shadowing. */
  reachable(): InventoryRecordWithOrigin[];
  get(id: string): InventoryRecordWithOrigin | undefined;
  /** True when the record lives in the holder's own tier. */
  owns(id: string): boolean;
  /** Resolve one record against this pool (and the out-of-pool parents). */
  resolve(record: InventoryRecord | InventoryRecordWithOrigin): ResolvedInventoryItem;
  /** Resolve the whole reachable (non-archived) pool. */
  resolved(): ResolvedInventoryItem[];
  /** Resolve by id (archived included); undefined when unknown. */
  resolveId(id: string): ResolvedInventoryItem | undefined;
}

type Layer = readonly InventoryRecordWithOrigin[];

/** Shadow layers given strongest first by id (the kernel's one rule). */
const shadow = (layers: readonly Layer[]) => shadowLayers(layers, (record) => record.id).byKey;

/**
 * Build a pool from tiers already in hand. Pure but for the parent map the
 * loader passes in; tests come through here too.
 */
export function buildInventoryPool(
  characterId: string | null,
  tiers: InventoryTierMounts,
  layers: { own: Layer; group: Layer; project: Layer; general: Layer },
  /** Archetypes outside these tiers that instances in them name; consulted only to resolve. */
  externalParents: ReadonlyMap<string, InventoryRecord> = new Map(),
  unreadMounts: readonly UnreadInventoryMount[] = [],
  consultedMounts: readonly string[] = [],
): InventoryPool {
  const strongestFirst = [layers.own, layers.group, layers.project, layers.general];
  const byId = shadow(strongestFirst);
  let reachableCache: InventoryRecordWithOrigin[] | null = null;
  const reachable = () => {
    reachableCache ??= Array.from(
      shadow(strongestFirst.map((layer) => layer.filter((record) => !record.archivedAt))).values(),
    );
    return reachableCache;
  };
  const ownIds = new Set(layers.own.map((record) => record.id));
  const lookup = (id: string) => byId.get(id) ?? externalParents.get(id);
  const warned = new Set<string>();
  const resolve = (record: InventoryRecord | InventoryRecordWithOrigin) => {
    const item = resolveItem(record, lookup);
    if (item.parentMissing && !warned.has(record.id)) {
      warned.add(record.id);
      logger.warn('[InventoryPool] Instance whose archetype exists nowhere; resolved to its own fields', {
        characterId,
        itemId: record.id,
        parentId: record.parentId,
        context: 'inventory',
      });
    }
    return item;
  };

  return {
    characterId,
    tiers,
    unreadMounts,
    consultedMounts,
    byId,
    own: layers.own,
    reachable,
    get: (id) => byId.get(id),
    owns: (id) => ownIds.has(id),
    resolve,
    resolved: () => reachable().map(resolve),
    resolveId: (id) => {
      const record = byId.get(id);
      return record ? resolve(record) : undefined;
    },
  };
}

/** One tier of the pool: its mounts strongest first, each record tagged with its origin. */
function inventoryTier(
  mountPointIds: readonly string[],
  originOf: (mountPointId: string) => InventoryOrigin,
): TierSpec<InventoryRecordWithOrigin> {
  return {
    mountPointIds,
    read: async (mountPointId) =>
      (await readInventoryRecords(mountPointId)).map((record) => ({ ...record, origin: originOf(mountPointId), mountPointId })),
  };
}

/**
 * The archetypes instances in the pool name that the pool itself cannot see.
 * They only fill instances in, never join the pool, so they carry no origin.
 */
async function fetchExternalParents(layers: readonly Layer[]): Promise<Map<string, InventoryRecord>> {
  const known = new Set(layers.flatMap((layer) => layer.map((record) => record.id)));
  const missing = new Set<string>();
  for (const layer of layers) {
    for (const record of layer) {
      if (record.parentId && !known.has(record.parentId)) missing.add(record.parentId);
    }
  }
  if (missing.size === 0) return new Map();
  const found = await findRecordsAnywhere(Array.from(missing));
  const out = new Map(Array.from(found, ([id, { record }]) => [id, record] as const));
  logger.debug('[InventoryPool] Fetched archetypes outside the pool', {
    wanted: missing.size,
    found: out.size,
    context: 'inventory',
  });
  return out;
}

export interface LoadInventoryPoolOptions {
  characterId: string;
  /** Resolve the project tier from this chat. */
  chatId?: string | null;
  /** Or name the project directly (no chat). */
  projectId?: string | null;
  /** The character's own records, already read. */
  ownRecords?: readonly InventoryRecord[];
}

/** The project's display name for its tier's origin; `'Project'` when it cannot be read. */
async function projectNameOf(
  repos: Partial<Pick<RepositoryContainer, 'projects'>>,
  projectId: string | null,
): Promise<string> {
  if (!projectId || !repos.projects) return 'Project';
  try {
    return (await repos.projects.findByIdRaw(projectId))?.name || 'Project';
  } catch (error) {
    logger.warn('[InventoryPool] Project name lookup failed', {
      projectId,
      context: 'inventory',
      error: getErrorMessage(error),
    });
    return 'Project';
  }
}

/**
 * Load a character's Inventory pool: own vault, groups, the project tier
 * (from `chatId` or `projectId`) and General. Each tier fails soft. A store, the
 * character's row, the chat's row or the General setting that cannot be read is
 * named in `unreadMounts`; a failed lookup of a group's or a project's stores
 * is not, because the resolvers answer no stores for it.
 */
export async function loadInventoryPool(
  repos: Pick<RepositoryContainer, 'characters' | 'chats'> & Partial<Pick<RepositoryContainer, 'projects'>>,
  opts: LoadInventoryPoolOptions,
): Promise<InventoryPool> {
  const { characterId } = opts;
  let projectId = opts.projectId ?? null;
  const unreadRows: UnreadInventoryMount[] = [];
  const { chatId } = opts;
  if (!projectId && chatId) {
    const chat = await readTierRow('inventory', CHAT_PROJECT_UNREAD, () => repos.chats.findById(chatId));
    projectId = chat.row?.projectId ?? null;
    unreadRows.push(...chat.unread);
  }

  // The own tier is keyed by the character's id while its store is not known,
  // as the Wardrobe's is.
  const own = await readTierRow('inventory', characterId, () => repos.characters.findByIdRaw(characterId));
  unreadRows.push(...own.unread);
  const character = own.row;
  const ownMountPointId = character?.characterDocumentMountPointId ?? null;
  const [groups, projectMountPointIds, generalTier, projectName] = await Promise.all([
    groupMountsFor(characterId),
    resolveProjectMountPointIds(projectId),
    generalTierMounts('inventory'),
    projectNameOf(repos, projectId),
  ]);
  const groupOriginByMount: Map<string, InventoryOrigin> = groupOriginMap(groups);
  const ownOrigin: InventoryOrigin = { scope: 'character', id: characterId, name: character?.name ?? '' };
  const projectOrigin: InventoryOrigin = { scope: 'project', id: projectId, name: projectName };

  // The own tier comes from the caller when it has just read it; otherwise
  // it is a tier like the rest. `readTiers` reads concurrently and joins the
  // bookkeeping in tier order (own, group, project, General), #155.
  const ownPreread = opts.ownRecords?.map((record) => ({
    ...record,
    origin: ownOrigin,
    mountPointId: ownMountPointId ?? undefined,
  }));
  const read = await readTiers('inventory', [
    inventoryTier(!ownPreread && ownMountPointId ? [ownMountPointId] : [], () => ownOrigin),
    inventoryTier(Array.from(groupOriginByMount.keys()), (mp) => groupOriginByMount.get(mp) as InventoryOrigin),
    inventoryTier(projectMountPointIds.filter((mp) => mp !== ownMountPointId), () => projectOrigin),
    inventoryTier(generalTier.mountPointIds, () => GENERAL_INVENTORY_ORIGIN),
  ]);
  const [readOwn, group, project, general] = read.layers;
  const ownRecords: InventoryRecordWithOrigin[] = ownPreread ?? readOwn;
  const unread = [...unreadRows, ...read.unread, ...generalTier.unread];
  const consulted = ownPreread && ownMountPointId ? [ownMountPointId, ...read.consulted] : read.consulted;
  const layers = { own: ownRecords, group, project, general };
  const pool = buildInventoryPool(
    characterId,
    { groupMountPointIds: Array.from(groupOriginByMount.keys()), projectMountPointIds },
    layers,
    await fetchExternalParents([ownRecords, group, project, general]),
    unread,
    consulted,
  );
  logger.debug('[InventoryPool] Loaded inventory pool', {
    characterId,
    chatId: opts.chatId ?? null,
    projectId,
    ownCount: ownRecords.length,
    groupCount: group.length,
    projectCount: project.length,
    generalCount: general.length,
    reachable: pool.byId.size,
    unread: unread.length,
    op: 'pool',
    context: 'inventory',
  });
  return pool;
}

/**
 * The pool a location writes against: a character's whole reach, or for a
 * shared tier its own folder plus Quilltap General (a project or group store
 * reaches General; General reaches only itself). What the instantiate picker
 * and a kit's member check walk.
 */
export async function loadPoolForLocation(
  repos: Pick<RepositoryContainer, 'characters' | 'chats'>,
  location: InventoryLocation,
  opts: { chatId?: string | null; projectId?: string | null } = {},
): Promise<InventoryPool> {
  if (location.characterId) {
    return loadInventoryPool(repos, { characterId: location.characterId, ...opts });
  }
  const own = (await location.readItems(true)).map((record) => ({
    ...record,
    origin: location.origin,
    mountPointId: location.mountPointId,
  }));
  const generalTier = location.scope === 'general' ? { mountPointIds: [], unread: [] } : await generalTierMounts('inventory');
  const read = await readTiers('inventory', [
    inventoryTier(generalTier.mountPointIds, () => GENERAL_INVENTORY_ORIGIN),
  ]);
  const [general] = read.layers;
  const unread = [...read.unread, ...generalTier.unread];
  const consulted = [location.mountPointId, ...read.consulted];
  const empty: InventoryRecordWithOrigin[] = [];
  return buildInventoryPool(
    null,
    { groupMountPointIds: [], projectMountPointIds: [] },
    { own, group: empty, project: empty, general },
    await fetchExternalParents([own, general]),
    unread,
    consulted,
  );
}

/** One pool per cast member for a chat. */
export async function loadCastInventoryPools(
  repos: Pick<RepositoryContainer, 'characters' | 'chats'>,
  chat: { id: string; projectId?: string | null },
  characterIds: readonly string[],
): Promise<Map<string, InventoryPool>> {
  const pools = await Promise.all(
    characterIds.map((characterId) =>
      loadInventoryPool(repos, { characterId, chatId: chat.id, projectId: chat.projectId ?? null }),
    ),
  );
  return new Map(characterIds.map((id, i) => [id, pools[i]]));
}
