/**
 * Wearable Pool — everything one character can reach, read once per request.
 *
 * The four tiers a character dresses from, in precedence order:
 * **character > group > project > general**. The character's own vault, the
 * stores of every group the character belongs to (resolved here, per
 * character — never per chat), the chat's project stores (passed in, or
 * resolved from `chatId` behind the project roster), and Quilltap General.
 *
 * Every lookup the wardrobe needs is a walk over this in-memory pool: an item
 * by id, a composite's components to any depth, an item by title, "is this
 * mine". Nothing here re-reads a tier, so a two-level composite costs one read
 * per tier rather than a vault read per nesting level.
 *
 * A batch that dresses a whole cast against one chat shares the
 * character-independent tiers (project + General) through `sharedTiers`, so
 * they are read once for everyone.
 *
 * Server-only.
 *
 * @module lib/wardrobe/pool
 */

import { logger } from '@/lib/logger';
import { groupMountsFor, groupOriginMap } from '@/lib/mount-index/reach';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { rosterGatedProjectId } from '@/lib/projects/roster-access';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { matchWearableTitle } from '@/lib/wardrobe/wearable-ref';
import { CHAT_PROJECT_UNREAD, generalTierMounts, readTierRow, readTiers, shadowLayers, type TierSpec, type UnreadMount } from '@/lib/mount-index/item-tiers';
import {
  GENERAL_WARDROBE_ORIGIN,
  type WardrobeItemWithOrigin,
  type WardrobeOrigin,
} from '@/lib/wardrobe/wardrobe-container';
import { getErrorMessage } from '@/lib/error-utils';

/** The shared mounts in scope for one character. */
export interface WardrobeTierMounts {
  /** Every store of every group the character belongs to, weakest first. */
  groupMountPointIds: string[];
  /** The chat's project stores. */
  projectMountPointIds: string[];
}

/** The character-independent tiers, archived included, each item tagged with its origin. */
export interface SharedTierItems {
  general: WardrobeItemWithOrigin[];
  project: WardrobeItemWithOrigin[];
  /** Shared mounts that failed to read. */
  unread?: UnreadMount[];
}

export interface WearablePool {
  characterId: string;
  tiers: WardrobeTierMounts;
  /**
   * Sources whose items are missing because the read failed: shared mounts by
   * id, and the character's own vault by the character's id (it is read
   * through its owner). A whole-set rewrite must not treat these as gone.
   */
  unread: readonly UnreadMount[];
  /** Every reachable item, archived included, shadowed character > group > project > general. */
  byId: ReadonlyMap<string, WardrobeItemWithOrigin>;
  /**
   * What the character can actually wear: archived items dropped from each
   * tier *before* shadowing, so an archived personal copy never hides a
   * shared item. Filter (e.g. `isDefault`) after this, never before.
   */
  wearable(): WardrobeItemWithOrigin[];
  get(id: string): WardrobeItemWithOrigin | undefined;
  /** The ids found, in the order asked; unknown ids are skipped. */
  getMany(ids: readonly string[]): WardrobeItemWithOrigin[];
  /** Case-insensitive title match: the character's own items first (archived included), then the wearable shared set. */
  findByTitle(title: string): WardrobeItemWithOrigin | undefined;
  /** The one "is this mine" predicate: the item lives in this character's vault. */
  owns(item: Pick<WardrobeItem, 'id' | 'characterId'>): boolean;
}

export interface LoadWearablePoolOptions {
  /**
   * The operator is choosing on the character's behalf (the Salon's outfit
   * dialog), so the project roster does not apply. Character tool calls never
   * set this. Only consulted when the project tier is resolved from `chatId`.
   */
  operator?: boolean;
  /** Resolve the project tier from this chat when no project mounts are passed. */
  chatId?: string | null;
  /** Share the character-independent tiers across a batch (see {@link createSharedTierLoader}). */
  sharedTiers?: Promise<SharedTierItems>;
  /**
   * The character's own items, already read by the caller (the vault writer's
   * cycle check has just read the folder). Skips the vault read.
   */
  ownItems?: readonly WardrobeItem[];
  /**
   * The origin the character's own items are tagged with. Defaults to the
   * character with no name; the browser's merged view passes its location's
   * origin, which carries the character's name.
   */
  ownOrigin?: WardrobeOrigin;
  /**
   * The origin the project tier's items are tagged with, when the caller
   * passes the project mounts and knows the project (see
   * {@link resolveOperatorProjectTier}). Ignored with `sharedTiers`.
   */
  projectOrigin?: WardrobeOrigin;
}

/**
 * One shared tier: its mounts strongest first, in the settled within-tier
 * order (`orderMounts`: membership order for groups, the official store first
 * for the project), read one at a time so a failed mount is recorded as
 * unread rather than swallowed.
 */
function wardrobeTier(
  repos: Pick<RepositoryContainer, 'wardrobe'>,
  mountPointIds: readonly string[],
  originOf: (mountPointId: string) => WardrobeOrigin,
): TierSpec<WardrobeItemWithOrigin> {
  return {
    mountPointIds,
    read: (mountPointId) => repos.wardrobe.readSharedTiers([mountPointId], true, originOf, { strict: true }),
  };
}

/** Read Quilltap General and the given project stores, archived included. */
export async function loadSharedTiers(
  repos: Pick<RepositoryContainer, 'wardrobe' | 'projects'>,
  projectMountPointIds: readonly string[],
  projectOrigin?: WardrobeOrigin,
): Promise<SharedTierItems> {
  const generalTier = await generalTierMounts('wardrobe');
  const read = await readTiers('wardrobe', [
    wardrobeTier(repos, generalTier.mountPointIds, () => GENERAL_WARDROBE_ORIGIN),
    wardrobeTier(repos, projectMountPointIds, () => projectOrigin ?? { scope: 'project', id: null, name: 'Project' }),
  ]);
  const [general, project] = read.layers;
  return { general, project, unread: [...read.unread, ...generalTier.unread] };
}

/**
 * A memoised shared-tier read for a batch: the first character to ask pays
 * for it, everyone after reuses it. Lazy, so a batch that never needs a pool
 * never reads a tier.
 */
export function createSharedTierLoader(
  repos: Pick<RepositoryContainer, 'wardrobe' | 'projects'>,
  projectMountPointIds: readonly string[],
  projectOrigin?: WardrobeOrigin,
): () => Promise<SharedTierItems> {
  let pending: Promise<SharedTierItems> | null = null;
  return () => {
    if (!pending) {
      pending = loadSharedTiers(repos, projectMountPointIds, projectOrigin).catch((error) => {
        logger.warn('[WearablePool] Failed to read shared wardrobe tiers; continuing without them', {
          projectMountCount: projectMountPointIds.length,
          context: 'wardrobe',
          error: getErrorMessage(error),
        });
        return { general: [], project: [], unread: [] };
      });
    }
    return pending;
  };
}

/** The project a chat belongs to: null for no chat or no project, and `unread` when the chat cannot be read. */
async function projectIdOfChat(
  repos: Pick<RepositoryContainer, 'chats'>,
  chatId: string,
): Promise<{ projectId: string | null; unread: UnreadMount[] }> {
  const { row, unread } = await readTierRow('wardrobe', CHAT_PROJECT_UNREAD, () => repos.chats.findById(chatId));
  return { projectId: row?.projectId ?? null, unread };
}

/**
 * The chat's project stores as this character may see them: none when the
 * chat has no project, or (unless `operator`) when the character is off the
 * project's roster (`lib/projects/roster-access.ts`). Fails soft to no stores,
 * with the tier in `unread` when the chat cannot be read.
 */
export async function resolveProjectTierForChat(
  repos: Pick<RepositoryContainer, 'chats'>,
  chatId: string | null | undefined,
  characterId: string | null | undefined,
  options: { operator?: boolean } = {},
): Promise<{ mountPointIds: string[]; unread: UnreadMount[] }> {
  if (!chatId) return { mountPointIds: [], unread: [] };
  const { projectId, unread } = await projectIdOfChat(repos, chatId);
  if (!projectId) return { mountPointIds: [], unread };
  const gated = options.operator ? projectId : await rosterGatedProjectId(projectId, characterId);
  if (!gated) {
    logger.debug('[WearablePool] Character off project roster — project wardrobe withheld', {
      chatId,
      projectId,
      characterId,
      context: 'wardrobe',
    });
    return { mountPointIds: [], unread };
  }
  return { mountPointIds: await resolveProjectMountPointIds(gated), unread };
}

/** The project tier the operator is looking through, resolved once. */
export interface OperatorProjectTier {
  /** The project named, or the chat's; null when there is none. */
  projectId: string | null;
  /** Its stores, official first then every linked store. */
  mountPointIds: string[];
  /** What the tier's items are tagged with; undefined without a project. */
  origin: WardrobeOrigin | undefined;
}

/**
 * The project tier for a view the operator is looking through (the wardrobe
 * browser's character view): an explicit `projectId` wins, otherwise the
 * chat's project. The operator chooses on the character's behalf, so the
 * project roster does not apply — the same reach the Salon's outfit dialog
 * gets from `loadWearablePool(..., { chatId, operator: true })`. Fails soft
 * to no project tier.
 */
export async function resolveOperatorProjectTier(
  repos: Pick<RepositoryContainer, 'chats' | 'projects'>,
  context: { projectId?: string | null; chatId?: string | null },
): Promise<OperatorProjectTier> {
  const projectId = context.projectId || (context.chatId ? (await projectIdOfChat(repos, context.chatId)).projectId : null);
  if (!projectId) return { projectId: null, mountPointIds: [], origin: undefined };
  const projectName = async (): Promise<string> => {
    try {
      return (await repos.projects.findByIdRaw(projectId))?.name || 'Project';
    } catch (error) {
      logger.warn('[WearablePool] Project name lookup failed', {
        projectId,
        context: 'wardrobe',
        error: getErrorMessage(error),
      });
      return 'Project';
    }
  };
  const [mountPointIds, name] = await Promise.all([resolveProjectMountPointIds(projectId), projectName()]);
  logger.debug('[WearablePool] Resolved the operator project tier', {
    projectId,
    fromChat: !context.projectId,
    chatId: context.chatId ?? null,
    projectMountCount: mountPointIds.length,
    context: 'wardrobe',
  });
  return {
    projectId,
    mountPointIds,
    origin: { scope: 'project', id: projectId, name },
  };
}

/** Shadow tiers given strongest first into one id map (the kernel's one rule). */
const shadow = (tiers: ReadonlyArray<readonly WardrobeItemWithOrigin[]>) =>
  shadowLayers(tiers, (item) => item.id).byKey;

/**
 * Build a pool from tiers already in hand. Pure — the loader below and tests
 * both come through here, so the precedence and archived rules live once.
 */
export function buildWearablePool(
  characterId: string,
  tierMounts: WardrobeTierMounts,
  layers: {
    own: readonly WardrobeItemWithOrigin[];
    group: readonly WardrobeItemWithOrigin[];
    project: readonly WardrobeItemWithOrigin[];
    general: readonly WardrobeItemWithOrigin[];
  },
  unread: readonly UnreadMount[] = [],
): WearablePool {
  const strongestFirst = [layers.own, layers.group, layers.project, layers.general];
  const byId = shadow(strongestFirst);
  let wearableCache: WardrobeItemWithOrigin[] | null = null;

  const wearable = (): WardrobeItemWithOrigin[] => {
    if (!wearableCache) {
      wearableCache = Array.from(
        shadow(strongestFirst.map((tier) => tier.filter((item) => !item.archivedAt))).values(),
      );
    }
    return wearableCache;
  };

  const ownIds = new Set(layers.own.map((item) => item.id));

  return {
    characterId,
    tiers: tierMounts,
    unread,
    byId,
    wearable,
    get: (id) => byId.get(id),
    getMany: (ids) => {
      const out: WardrobeItemWithOrigin[] = [];
      const seen = new Set<string>();
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const item = byId.get(id);
        if (item) out.push(item);
      }
      return out;
    },
    // The title rule is `matchWearableTitle` (`wearable-ref.ts`), shared with
    // the Workbench's reference chips: own items first, then the wearable
    // shared set.
    findByTitle: (title) =>
      matchWearableTitle(layers.own, title) ??
      matchWearableTitle(
        wearable().filter((item) => !ownIds.has(item.id)),
        title,
      ),
    owns: (item) => item.characterId === characterId && ownIds.has(item.id),
  };
}

/**
 * Load a character's wearable pool. Pass the project tier when the caller
 * already holds it; otherwise give `chatId` and it is resolved (roster-gated)
 * here. The group tier is always resolved here. Each tier fails soft on its
 * own: one unreadable store narrows the pool, it never empties it.
 */
export async function loadWearablePool(
  repos: Pick<RepositoryContainer, 'wardrobe' | 'projects' | 'chats'>,
  characterId: string,
  projectMountPointIds?: readonly string[],
  opts: LoadWearablePoolOptions = {},
): Promise<WearablePool> {
  const projectTier =
    projectMountPointIds !== undefined
      ? { mountPointIds: Array.from(projectMountPointIds), unread: [] }
      : await resolveProjectTierForChat(repos, opts.chatId, characterId, { operator: opts.operator });
  const projectIds = projectTier.mountPointIds;

  const [groups, shared] = await Promise.all([
    groupMountsFor(characterId),
    opts.sharedTiers ?? createSharedTierLoader(repos, projectIds, opts.projectOrigin)(),
  ]);

  const groupOriginByMount: Map<string, WardrobeOrigin> = groupOriginMap(groups);
  const groupMountPointIds = Array.from(groupOriginByMount.keys());
  const ownOrigin: WardrobeOrigin = opts.ownOrigin ?? { scope: 'character', id: characterId, name: '' };
  // The own tier is read through its owner (the vault overlay resolves the
  // mount), so it is keyed by the character's id; skipped when handed over.
  const read = await readTiers<WardrobeItemWithOrigin>('wardrobe', [
    {
      mountPointIds: opts.ownItems ? [] : [characterId],
      read: async () => (await repos.wardrobe.findByCharacterId(characterId, true)).map((item) => ({ ...item, characterId, origin: ownOrigin })),
    },
    wardrobeTier(repos, groupMountPointIds, (mp) => groupOriginByMount.get(mp)!),
  ]);
  const own = opts.ownItems
    ? opts.ownItems.map((item) => ({ ...item, characterId, origin: ownOrigin }))
    : read.layers[0];
  const group = read.layers[1];
  const unread = [...projectTier.unread, ...read.unread, ...(shared.unread ?? [])];

  const pool = buildWearablePool(
    characterId,
    { groupMountPointIds, projectMountPointIds: projectIds },
    { own, group, project: shared.project, general: shared.general },
    unread,
  );

  logger.debug('[WearablePool] Loaded wearable pool', {
    characterId,
    ownCount: own.length,
    groupCount: group.length,
    projectCount: shared.project.length,
    generalCount: shared.general.length,
    reachable: pool.byId.size,
    groupMountCount: groupMountPointIds.length,
    projectMountCount: projectIds.length,
    unread: unread.length,
    context: 'wardrobe',
  });
  return pool;
}

/**
 * Every item reachable from a set of root ids, transitively through
 * `componentItemIds` — a pure walk over the pool, for callers that want a
 * small lookup (a composite and its parts) rather than the whole pool.
 */
export function componentGraph(pool: WearablePool, rootIds: readonly string[]): Map<string, WardrobeItemWithOrigin> {
  const out = new Map<string, WardrobeItemWithOrigin>();
  const queue = [...rootIds];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (out.has(id)) continue;
    const item = pool.get(id);
    if (!item) continue;
    out.set(id, item);
    queue.push(...(item.componentItemIds ?? []));
  }
  return out;
}

/**
 * One pool per cast member for a chat, sharing the project and General reads
 * across the cast. Each character still sees only their own groups. The
 * operator is reading (the outfit summary), so the project roster doesn't
 * apply.
 */
export async function loadCastPools(
  repos: Pick<RepositoryContainer, 'wardrobe' | 'projects' | 'chats'>,
  projectId: string | null | undefined,
  characterIds: readonly string[],
): Promise<Map<string, WearablePool>> {
  const projectMountPointIds = await resolveProjectMountPointIds(projectId ?? null);
  const sharedTiers = createSharedTierLoader(repos, projectMountPointIds)();
  const pools = await Promise.all(
    characterIds.map((characterId) =>
      loadWearablePool(repos, characterId, projectMountPointIds, { sharedTiers }),
    ),
  );
  return new Map(characterIds.map((id, i) => [id, pools[i]]));
}
