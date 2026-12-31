/**
 * Tiered Mount Pool — single source of truth for the "tri-tier" content pattern.
 *
 * Several features read content from up to five tiers of document stores,
 * ranked by how "close" the store is to the responding character:
 *
 *   1. character — the responding character's own vault
 *   2. participant — the vaults of the OTHER characters present in a chat
 *      (multi-character document access only; not a search/knowledge tier)
 *   3. group — the official + linked stores of every group the RESPONDING
 *      character is a member of (per-character, NOT per-chat — a character never
 *      gains a co-participant's group stores)
 *   4. project — the active chat's project's official store, then every store
 *      linked to it
 *   5. global — the singleton "Quilltap General" mount
 *
 * Knowledge injection (`lib/chat/context/knowledge-injector.ts`), the
 * scriptorium search tool (`lib/tools/handlers/search-scriptorium-handler.ts`),
 * wardrobe resolution (`lib/database/repositories/wardrobe.repository.ts`), and
 * the document-edit path resolver (`lib/doc-edit/path-resolver.ts`) all used to
 * re-derive this triple with their own (subtly divergent) dedup rules. This
 * module consolidates that logic so:
 *
 *   - the dedup order is defined exactly once (`dedupeTierTriple`);
 *   - the resolution (DB lookups, ownership gate, participant vaults, graceful
 *     global-null) lives in one place (`resolveTieredMountPool`);
 *   - features can test mount membership uniformly (`flattenTierPool`).
 *
 * A tier whose stores could not be listed is in the answer's `unread`
 * (`unread-tier.ts`), so nobody takes it for an empty one.
 *
 * @module mount-index/tiered-mount-pool
 */

import { getGeneralMountPointId } from '@/lib/instance-settings';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { rosterGatedProjectId } from '@/lib/projects/roster-access';
import { noMounts, readForTier, type TierMounts, type UnreadTier } from '@/lib/mount-index/unread-tier';

/** Which tier a given mount point belongs to within a resolved pool. */
export type MountTier = 'character' | 'participant' | 'group' | 'project' | 'global';

/**
 * The inputs needed to resolve a pool. Provide ids; the helper does the DB
 * lookups. `characterMountPointId` may be passed pre-resolved to skip the
 * character lookup on hot paths (ignored when `requireOwnership` forces a
 * lookup).
 */
export interface TierContext {
  /**
   * Calling user. Required only when `requireOwnership` is set — the ownership
   * gate fails closed (excludes the character vault) when this is absent.
   */
  userId?: string;
  /** Responding character id — resolved to its vault mount. */
  characterId?: string | null;
  /**
   * Pre-resolved responding-character vault mount. Used as a fast path by
   * callers that already hold the character object. Ignored when
   * `requireOwnership` is set (ownership demands a fresh lookup).
   */
  characterMountPointId?: string | null;
  /**
   * Other character ids whose vaults should be admitted as the `participant`
   * tier. Only consulted when `includeParticipants` is set.
   */
  characterIds?: string[];
  /** Active chat's project id — resolved to its linked store mounts. */
  projectId?: string | null;
}

export interface TierResolveOptions {
  /**
   * The project roster (`lib/projects/roster-access.ts`). `gated`: a character
   * off the project's roster gets no project tier — the character's own reach
   * (doc tools, the scriptorium search). `open`: the roster does not apply
   * (the per-turn context build, custom tools and presets). No default: every
   * caller states which it means.
   */
  roster: 'gated' | 'open';
  /**
   * Stores that may not be read (`storeOutOfSight`, `capabilities.ts`): one that
   * an import is building, or whose folder nobody has opened here. A frozen store
   * is none of them and is always in the pool. `drop`: such a store drops out.
   * `keep`: the pool carries it, and whatever opens a store asks. No default: every
   * caller states which it means.
   */
  outOfSight: 'drop' | 'keep';
  /**
   * Gate the character vault on ownership: only admit it when the character's
   * `userId` matches the context `userId`. Used by character tool handlers
   * (the scriptorium search). Off by default — callers that already vetted the
   * character (the per-turn context builder) skip the extra lookup.
   */
  requireOwnership?: boolean;
  /**
   * Resolve `characterIds` into the `participant` tier. Used by the document
   * path resolver to admit every chat participant's vault.
   */
  includeParticipants?: boolean;
}

/** The stores of a reach by tier. Each mount appears in exactly one bucket. */
export interface TierLists {
  characterMountPointId: string | null;
  participantMountPointIds: string[];
  groupMountPointIds: string[];
  projectMountPointIds: string[];
  globalMountPointId: string | null;
}

/** A resolved, deduped pool, and the tiers it could not list whole. */
export interface TieredMountPool extends TierLists {
  /** Empty when every tier was read. What is missing from the lists may be in one of these. */
  unread: UnreadTier[];
}

/** A pool's project tier, for a reader that takes that tier alone. */
export const projectTierOf = (pool: TieredMountPool): TierMounts => ({
  mountPointIds: pool.projectMountPointIds,
  unread: pool.unread.filter(({ tier }) => tier === 'project'),
});

/**
 * The scoped-tier subset that search/knowledge consumers care about. Excludes
 * the participant tier (which is resolved/deduped separately). `groupMountPointIds`
 * is optional so callers that predate the group tier (e.g. the knowledge injector's
 * local dedup) can omit it and get the legacy character/project/global behavior.
 */
export interface TierTriple {
  characterMountPointId: string | null;
  groupMountPointIds?: string[];
  projectMountPointIds: string[];
  globalMountPointId: string | null;
}

/**
 * Canonical dedup for the scoped-tier set. A mount must never enter more than
 * one tier; precedence among the scoped tiers is
 * **character > group > project > global**. (The participant tier is deduped
 * separately in `resolveTieredMountPool` — it sits between character and group
 * in the overall ranking but is never subject to this triple's dedup because it
 * carries peer vaults, not the responding character's own scoped stores.) This
 * is the ONE place the scoped dedup rule is implemented — every resolver and the
 * knowledge injector funnel through it so the priority can't drift.
 */
export function dedupeTierTriple(
  triple: TierTriple,
): Omit<TierLists, 'participantMountPointIds'> {
  const characterMountPointId = triple.characterMountPointId ?? null;

  // Group: closest after character. Drop any mount that equals the character
  // vault; dedup within the group set.
  const groupSeen = new Set<string>();
  const groupMountPointIds: string[] = [];
  for (const id of triple.groupMountPointIds ?? []) {
    if (!id) continue;
    if (id === characterMountPointId) continue;
    if (groupSeen.has(id)) continue;
    groupSeen.add(id);
    groupMountPointIds.push(id);
  }

  // Global: nulled when it collides with a closer tier (character or group).
  // A project collision is resolved by dropping the project mount (below),
  // preserving the legacy global-over-project edge case — which never arises for
  // the "Quilltap General" singleton in practice.
  let globalMountPointId = triple.globalMountPointId ?? null;
  if (
    globalMountPointId &&
    (globalMountPointId === characterMountPointId || groupSeen.has(globalMountPointId))
  ) {
    globalMountPointId = null;
  }

  // Project: excludes character, every group mount, and global; dedup within.
  const seen = new Set<string>();
  const projectMountPointIds: string[] = [];
  for (const id of triple.projectMountPointIds ?? []) {
    if (!id) continue;
    if (id === characterMountPointId) continue;
    if (groupSeen.has(id)) continue;
    if (id === globalMountPointId) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    projectMountPointIds.push(id);
  }

  return { characterMountPointId, groupMountPointIds, projectMountPointIds, globalMountPointId };
}

/**
 * Resolve just the project tier — the project's official store first, then
 * every other store linked to it, deduped. The one definition of the project
 * tier: every reach walk (the pools, the transfer probe, the picker, the
 * knowledge searches) reads it from here. Empty for a missing project id; a
 * failed lookup costs only the part that failed, and the tier is `unread`.
 */
export async function resolveProjectMountPointIds(
  projectId: string | null | undefined,
): Promise<TierMounts> {
  if (!projectId) return noMounts();
  const repos = getRepositories();
  const unread: UnreadTier[] = [];
  const of = { tier: 'project', ownerId: projectId } as const;
  const project = await readForTier(unread, of, () => repos.projects.findByIdRaw(projectId));
  const links = await readForTier(unread, of, () => repos.projectDocMountLinks.findByProjectId(projectId));
  return { mountPointIds: officialThenLinked(project, links), unread };
}

/** An owner's stores: the official one first, then every linked one, each once. */
function officialThenLinked(
  owner: { officialMountPointId?: string | null } | null | undefined,
  links: ReadonlyArray<{ mountPointId: string }> | undefined,
): string[] {
  const ids = new Set<string>();
  if (owner?.officialMountPointId) ids.add(owner.officialMountPointId);
  for (const link of links ?? []) ids.add(link.mountPointId);
  return [...ids];
}

/** One group's name and stores. A failed lookup costs only the part that failed. */
async function readGroupStores(groupId: string): Promise<TierMounts & { name: string }> {
  const repos = getRepositories();
  const unread: UnreadTier[] = [];
  const of = { tier: 'group', ownerId: groupId } as const;
  // findByIdRaw avoids a store read on this hot path — we only need the
  // group's name and officialMountPointId pointer, not its hydrated content.
  const group = await readForTier(unread, of, () => repos.groups.findByIdRaw(groupId));
  const links = await readForTier(unread, of, () => repos.groupDocMountLinks.findByGroupId(groupId));
  return { name: group?.name ?? '', mountPointIds: officialThenLinked(group, links), unread };
}

/**
 * One group's stores: its official store plus every store linked to it. For a
 * caller that holds a group rather than a member (the Scenario Builder launched
 * from a group's page). What could not be listed is in `unread`.
 */
export async function resolveMountPointIdsForGroup(
  groupId: string | null | undefined,
): Promise<TierMounts> {
  if (!groupId) return noMounts();
  const { mountPointIds, unread } = await readGroupStores(groupId);
  return { mountPointIds, unread };
}

/** One group's share of a character's group tier. */
export interface GroupMounts {
  group: { id: string; name: string };
  mountPointIds: string[];
}

/** A character's group tier, kept grouped, and what of it could not be listed. */
export interface CharacterGroupMounts {
  groups: GroupMounts[];
  unread: UnreadTier[];
}

/**
 * The group tier for a character, kept grouped: one entry per group the
 * character belongs to, in membership order, each carrying that group's
 * official store first and its linked stores after. A store linked to two of
 * the character's groups is credited to the first only, so every mount appears
 * exactly once across the result. Groups left with no stores are dropped
 * unless `includeEmpty` (a listing of the character's groups, not a walk).
 *
 * Callers that need to say *which* group a shared item hangs in (the wardrobe
 * dialog's origin chip) use this; everyone else uses the flat
 * {@link resolveGroupMountPointIdsForCharacter}, which is defined over this
 * function so the two orders cannot drift. Memberships that cannot be read
 * (`ownerId` is the character) and a group whose stores cannot be listed
 * (`ownerId` is the group) are in `unread`; the other groups are still here.
 */
export async function resolveGroupMountsForCharacter(
  characterId: string | null | undefined,
  opts: { includeEmpty?: boolean } = {},
): Promise<CharacterGroupMounts> {
  const unread: UnreadTier[] = [];
  const groups: GroupMounts[] = [];
  if (!characterId) return { groups, unread };
  const repos = getRepositories();
  const memberships = await readForTier(unread, { tier: 'group', ownerId: characterId }, () =>
    repos.groupCharacterMembers.findByCharacterId(characterId));
  const claimed = new Set<string>();
  for (const { groupId } of memberships ?? []) {
    const stores = await readGroupStores(groupId);
    unread.push(...stores.unread);
    const mountPointIds = stores.mountPointIds.filter((id) => !claimed.has(id));
    for (const id of mountPointIds) claimed.add(id);
    if (mountPointIds.length === 0 && !opts.includeEmpty) continue;
    groups.push({ group: { id: groupId, name: stores.name }, mountPointIds });
  }
  return { groups, unread };
}

/**
 * Resolve just the group tier — the union of the official store and every linked
 * store across all groups the given character is a member of. Keyed on the
 * RESPONDING character (never the chat): a character only ever sees its own
 * groups' stores. A cheap helper for callers that only need the group tier.
 */
export async function resolveGroupMountPointIdsForCharacter(
  characterId: string | null | undefined,
): Promise<TierMounts> {
  const { groups, unread } = await resolveGroupMountsForCharacter(characterId);
  return { mountPointIds: groups.flatMap((g) => g.mountPointIds), unread };
}

/**
 * Resolve the project tier from a chat id — loads the chat, then its project's
 * linked stores. Convenience for callers (background jobs, tool handlers) that
 * hold a chat id but not a project id. Empty when the chat is project-less;
 * `unread` when the chat cannot be read, because it may have a project.
 */
export async function resolveProjectMountPointIdsForChat(
  chatId: string | null | undefined,
): Promise<TierMounts> {
  if (!chatId) return noMounts();
  const unread: UnreadTier[] = [];
  const chat = await readForTier(unread, { tier: 'project', ownerId: null }, () => getRepositories().chats.findById(chatId));
  return unread.length > 0 ? { mountPointIds: [], unread } : resolveProjectMountPointIds(chat?.projectId ?? null);
}

/**
 * Resolve the tri-tier mount pool for a context. Does the DB lookups, applies
 * the optional ownership gate and participant inclusion, then dedups via
 * `dedupeTierTriple`. A tier whose mount isn't provisioned is empty; one whose
 * lookup fails is left out and named in `unread`.
 */
export async function resolveTieredMountPool(
  ctx: TierContext,
  opts: TierResolveOptions,
): Promise<TieredMountPool> {
  const { requireOwnership = false, includeParticipants = false } = opts;
  const repos = getRepositories();
  const unread: UnreadTier[] = [];

  // 1. Responding character's vault (optionally ownership-gated).
  //
  //    Every character read in this walk is `findByIdRaw`: the owner and the
  //    vault pointer are columns on the row, and the hydrating `findById`
  //    throws when the vault cannot be read. A throw here drops the tier, so
  //    a character with a broken vault file would lose reach to the vault
  //    that holds the file to repair.
  let characterMountPointId: string | null = null;
  const { characterId } = ctx;
  if (!requireOwnership && ctx.characterMountPointId) {
    characterMountPointId = ctx.characterMountPointId;
  } else if (characterId) {
    const character = await readForTier(unread, { tier: 'character', ownerId: characterId }, () =>
      repos.characters.findByIdRaw(characterId));
    characterMountPointId = character?.characterDocumentMountPointId ?? null;
  }

  // 2. Group stores — official + linked stores of every group the RESPONDING
  //    character belongs to. Per-character (keyed on ctx.characterId), never the
  //    chat: a character never gains a co-participant's group stores.
  const group = await resolveGroupMountPointIdsForCharacter(characterId);
  unread.push(...group.unread);

  // 3. Project stores — official first, then every linked store. Under
  //    `roster: 'gated'` a character off the project's roster gets none.
  let projectId = ctx.projectId ?? null;
  if (projectId && opts.roster === 'gated') {
    // A roster that cannot be read keeps the project closed, but its tier is
    // not known to be empty.
    const named = projectId;
    projectId = (await readForTier(unread, { tier: 'project', ownerId: named }, () =>
      rosterGatedProjectId(named, characterId ?? null))) ?? null;
    if (!projectId) {
      logger.debug('Character off project roster — project tier withheld', {
        projectId: ctx.projectId,
        characterId: characterId ?? null,
      });
    }
  }
  const project = await resolveProjectMountPointIds(projectId);
  unread.push(...project.unread);

  // 4. Quilltap General singleton (null during the pre-provisioning window).
  const globalMountPointId =
    (await readForTier(unread, { tier: 'general', ownerId: null }, getGeneralMountPointId)) ?? null;

  // 5. Canonical dedup of the scoped tiers (character > group > project > global).
  const deduped = dedupeTierTriple({
    characterMountPointId,
    groupMountPointIds: group.mountPointIds,
    projectMountPointIds: project.mountPointIds,
    globalMountPointId,
  });

  // 6. Participant vaults — admitted into their own tier, excluded from every
  //    other resolved tier (including group) so each mount classifies into
  //    exactly one bucket.
  const participantMountPointIds: string[] = [];
  if (includeParticipants && ctx.characterIds && ctx.characterIds.length > 0) {
    const excluded = new Set<string>([
      ...(deduped.characterMountPointId ? [deduped.characterMountPointId] : []),
      ...deduped.groupMountPointIds,
      ...deduped.projectMountPointIds,
      ...(deduped.globalMountPointId ? [deduped.globalMountPointId] : []),
    ]);
    const seen = new Set<string>();
    for (const participantId of ctx.characterIds) {
      if (!participantId) continue;
      const character = await readForTier(unread, { tier: 'participant', ownerId: participantId }, () =>
        repos.characters.findByIdRaw(participantId));
      const mp = character?.characterDocumentMountPointId;
      if (mp && !excluded.has(mp) && !seen.has(mp)) {
        seen.add(mp);
        participantMountPointIds.push(mp);
      }
    }
  }

  const pool: TieredMountPool = { ...deduped, participantMountPointIds, unread };
  logger.debug('Resolved tiered mount pool', {
    characterId: characterId ?? null,
    hasCharacterVault: pool.characterMountPointId !== null,
    participants: pool.participantMountPointIds.length,
    groups: pool.groupMountPointIds.length,
    projects: pool.projectMountPointIds.length,
    hasGeneral: pool.globalMountPointId !== null,
    unread: pool.unread.length,
  });
  return opts.outOfSight === 'drop' ? dropMountsOutOfSight(pool) : pool;
}

/**
 * The pool without the stores that may not be read. One that cannot be looked up
 * is left out as well, because it cannot be offered, and its tier is `unread`: why
 * it is out is not known.
 */
async function dropMountsOutOfSight(pool: TieredMountPool): Promise<TieredMountPool> {
  const repos = getRepositories();
  const unread = [...pool.unread];
  let dropped = 0;
  const inSight = async (tier: UnreadTier['tier'], ids: readonly string[]): Promise<string[]> => {
    const kept: string[] = [];
    for (const id of ids) {
      const before = unread.length;
      const mount = await readForTier(unread, { tier, ownerId: null }, () => repos.docMountPoints.findById(id));
      if (mount && storeMayBeRead(mount)) kept.push(id);
      else if (unread.length === before) dropped++;
    }
    return kept;
  };
  const only = (id: string | null) => (id ? [id] : []);
  const result: TieredMountPool = {
    characterMountPointId: (await inSight('character', only(pool.characterMountPointId)))[0] ?? null,
    participantMountPointIds: await inSight('participant', pool.participantMountPointIds),
    groupMountPointIds: await inSight('group', pool.groupMountPointIds),
    projectMountPointIds: await inSight('project', pool.projectMountPointIds),
    globalMountPointId: (await inSight('general', only(pool.globalMountPointId)))[0] ?? null,
    unread,
  };
  if (dropped > 0) logger.debug('Stores that may not be read left out of the pool', { dropped });
  return result;
}

/**
 * Flatten a pool into a deduped id list. `scope` narrows the selection the same
 * way the scriptorium search tool does ('character' | 'project' | 'all').
 * `includeParticipants` folds the participant tier into the result (the
 * document path resolver wants it; search does not).
 */
export function flattenTierPool(
  pool: TierLists,
  opts: {
    scope?: 'all' | 'character' | 'group' | 'project';
    includeParticipants?: boolean;
  } = {},
): string[] {
  const { scope = 'all', includeParticipants = false } = opts;
  const ids = new Set<string>();
  const addCharacterTier = () => {
    if (pool.characterMountPointId) ids.add(pool.characterMountPointId);
    if (includeParticipants) {
      for (const id of pool.participantMountPointIds) ids.add(id);
    }
  };
  if (scope === 'character') {
    addCharacterTier();
  } else if (scope === 'group') {
    for (const id of pool.groupMountPointIds) ids.add(id);
  } else if (scope === 'project') {
    for (const id of pool.projectMountPointIds) ids.add(id);
  } else {
    addCharacterTier();
    for (const id of pool.groupMountPointIds) ids.add(id);
    for (const id of pool.projectMountPointIds) ids.add(id);
    if (pool.globalMountPointId) ids.add(pool.globalMountPointId);
  }
  return [...ids];
}
