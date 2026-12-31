/**
 * Reach — what a character, or a cast, can reach, settled once.
 *
 * Quilltap has one idea about stores: a character reaches four tiers,
 * **character vault > group stores > project stores > Quilltap General**,
 * nearer shadowing farther. `tiered-mount-pool.ts` is the forward walk for one
 * character; this module is everything around it that used to be copied at
 * call sites:
 *
 *   - {@link resolveOwnerStore} — `{ scope, id }` to the owner's official
 *     store (the three `resolveXxxLocation` chokepoints are wrappers over it).
 *     Only a writer passes `ensure`; a read never provisions.
 *   - {@link resolveProjectStore} — "which store is the project's", with the
 *     store row and why there is none (unset, missing, frozen, out of sight). The doc
 *     tools' `project` scope, the upload bridge and the move sweep all ask
 *     here, so they cannot disagree (#425).
 *   - {@link groupMountsFor} / {@link groupOriginMap} — the group tier kept
 *     grouped, in membership order, and the "which group is this mount"
 *     origin map.
 *   - {@link resolveCastPool} / {@link castGroupMounts} — a cast's reach (the
 *     Scenario Builder, the operator's document picker, the cast's scenario
 *     menu): the union over the live cast.
 *   - {@link orderMounts} / {@link bucketMounts} — a pool as an ordered probe
 *     list, or as knowledge tiers with their literal-phrase boosts.
 *   - {@link classifyMount} — the reverse question: whose store is this mount?
 *
 * Every walk answers `unread` beside its stores: the tiers it could not list
 * (`unread-tier.ts`, with `requireWholeReach` for an act that needs them all).
 *
 * Settled rules (Refactor 4.12, tier walk §5.1):
 *
 *   - The project tier is every linked store, the official store first.
 *   - A character's group tier is the character's own groups; a cast's is the
 *     union over the live cast.
 *   - Inside a tier, the earlier mount wins: membership order, and the first
 *     group to claim a shared store keeps it. Readers that shadow
 *     weakest-first reverse {@link orderMounts}' order; nobody sorts by id.
 *   - The project roster and a store that is out of sight are named options on the
 *     forward walk (`roster`, `outOfSight`), never applied around it.
 *   - An archived character's vault still reads (its items stay visible) and
 *     refuses writes; scenarios refuse it outright, by option.
 *
 * Server-only.
 *
 * @module mount-index/reach
 */

import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import {
  dedupeTierTriple,
  resolveGroupMountsForCharacter,
  resolveMountPointIdsForGroup,
  resolveProjectMountPointIds,
  type GroupMounts,
  type MountTier,
  type TieredMountPool,
  type TierLists,
} from '@/lib/mount-index/tiered-mount-pool';
import {
  LITERAL_BOOST_CHARACTER,
  LITERAL_BOOST_GLOBAL,
  LITERAL_BOOST_GROUP,
  LITERAL_BOOST_PROJECT,
} from '@/lib/embedding/literal-boost';
import { noMounts, readForTier, type TierMounts, type UnreadTier } from '@/lib/mount-index/unread-tier';
import { storeIsFrozen, storeMayBeRead } from '@/lib/mount-index/capabilities';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';

export type { GroupMounts, MountTier, TieredMountPool } from '@/lib/mount-index/tiered-mount-pool';

/** A project's stores, official first then every linked store (the project tier). */
export { resolveProjectMountPointIds };

const errMsg = (error: unknown): string => (getErrorMessage(error));

/** The four owners a store can belong to. */
export type OwnerScope = 'character' | 'group' | 'project' | 'general';

/** The slice of a raw character row the reach helpers hand back. */
export interface ReachCharacterRow {
  id: string;
  name: string;
  archivedAt?: string | null;
  characterDocumentMountPointId?: string | null;
  defaultScenarioId?: string | null;
}

// ============================================================================
// Owner → official store
// ============================================================================

export interface ResolveOwnerStoreOptions {
  /**
   * Provision a missing project/group store and heal `folder` inside it (for
   * General, only the folder). For writers only — a read probe omits it and
   * gets null for a store that does not exist yet. `onFolderFailure` decides
   * whether a folder that cannot be made is logged and swallowed (the write
   * re-creates it) or rethrown (the caller must see it). A store that is switched
   * off or being converted gets no folder and still resolves: it can be read, and
   * the write that follows is refused by its own door.
   */
  ensure?: { folder: string; onFolderFailure: 'swallow' | 'throw' };
  /**
   * `allow`: an archived character's vault resolves (it reads; writes refuse
   * at the writer). `refuse`: an archived character resolves to null.
   */
  archived: 'allow' | 'refuse';
  /** A tag for the log lines, e.g. `'wardrobe'`. */
  context?: string;
}

/** An owner's store, as {@link resolveOwnerStore} found it. */
export interface OwnerStore {
  scope: OwnerScope;
  mountPointId: string;
  /** The owner: a character, project or group; `id: null` for General. */
  owner: { id: string | null; name: string };
  /** The raw character row, for the character scope. */
  character?: ReachCharacterRow;
}

async function ensureOwnerFolder(
  mountPointId: string,
  ensure: NonNullable<ResolveOwnerStoreOptions['ensure']>,
  context: string | undefined,
): Promise<void> {
  try {
    await ensureFolderPath(mountPointId, ensure.folder);
  } catch (error) {
    // Its owner can still be read; a write into the folder is refused by the store itself.
    if (isStoreShut(error)) {
      logger.debug(`[Reach] No ${ensure.folder} folder made: the store takes no write`, { mountPointId, folder: ensure.folder, context });
      return;
    }
    logger.warn(`[Reach] Failed to ensure ${ensure.folder} folder`, {
      mountPointId,
      folder: ensure.folder,
      context,
      error: errMsg(error),
    });
    if (ensure.onFolderFailure === 'throw') throw error;
  }
}

/**
 * Resolve `{ scope, id }` to the owner's store, or null when the owner is
 * missing (or, for a character, archived under
 * `archived: 'refuse'`), when a non-General scope arrives without an id, or
 * when the store does not exist and `ensure` is off (or cannot be made).
 *
 * Reads are raw: only the owner's name and store pointer are wanted, and a
 * broken vault overlay should cost a null rather than a throw.
 */
export async function resolveOwnerStore(
  scope: OwnerScope,
  id: string | null | undefined,
  repos: Pick<RepositoryContainer, 'characters' | 'projects' | 'groups'>,
  opts: ResolveOwnerStoreOptions,
): Promise<OwnerStore | null> {
  const { ensure, context } = opts;

  if (scope === 'general') {
    const mountPointId = await getGeneralMountPointId();
    if (!mountPointId) return null;
    if (ensure) await ensureOwnerFolder(mountPointId, ensure, context);
    return { scope, mountPointId, owner: { id: null, name: 'Quilltap General' } };
  }

  if (!id) return null;

  if (scope === 'character') {
    const character = (await repos.characters.findByIdRaw(id)) as ReachCharacterRow | null;
    if (!character) return null;
    if (opts.archived === 'refuse' && character.archivedAt) {
      logger.debug('[Reach] Archived character refused', { characterId: id, context });
      return null;
    }
    const mountPointId = character.characterDocumentMountPointId;
    if (!mountPointId) return null;
    return { scope, mountPointId, owner: { id: character.id, name: character.name }, character };
  }

  const owner =
    scope === 'project' ? await repos.projects.findByIdRaw(id) : await repos.groups.findByIdRaw(id);
  if (!owner) return null;

  let mountPointId: string | null;
  if (ensure) {
    const fallbackName = owner.name || (scope === 'project' ? 'Project' : 'Group');
    const ensured = await ensureOwnerOfficialStore(scope, owner.id, fallbackName);
    if (!ensured) return null;
    mountPointId = ensured.mountPointId;
    await ensureOwnerFolder(mountPointId, ensure, context);
  } else {
    mountPointId = owner.officialMountPointId ?? null;
  }
  if (!mountPointId) return null;

  return { scope, mountPointId, owner: { id: owner.id, name: owner.name } };
}

// ============================================================================
// The project's store
// ============================================================================

/**
 * Why {@link resolveProjectStore} has, or has not, a store to hand back:
 *
 *   - `ok`: the project names a store and it is there, switched on.
 *   - `no-project`: there is no such project (or no id was given).
 *   - `unset`: the project names no official store — one from before the
 *     project-store cutover that the startup heal has not reached. The only
 *     state in which a caller may fall back to anything else.
 *   - `missing`: the project names a store whose row is gone.
 *   - `frozen`: the project names a store that is switched off. It is read like
 *     any other, so it is still returned as `store`, except to a caller that is
 *     `for: 'write'`.
 *   - `out-of-sight`: it is switched off and is no frozen store
 *     (`storeOutOfSight`, `capabilities.ts`). Only `for: 'row'` gets it.
 */
export type ProjectStoreStatus = 'ok' | 'no-project' | 'unset' | 'missing' | 'frozen' | 'out-of-sight';

/** A project's official store, as {@link resolveProjectStore} found it. */
export interface ProjectStoreResolution {
  /** The store to use, or null when there is none the caller may use. */
  store: DocMountPoint | null;
  status: ProjectStoreStatus;
  /** The id the project names, whether or not the store can be used. */
  mountPointId: string | null;
  /** The named store's name, when its row exists (a frozen store has one). */
  storeName: string | null;
  projectName: string | null;
}

export interface ResolveProjectStoreOptions {
  /**
   * What the store is wanted for. `read`: its files are read, so a frozen store
   * comes back and one that is out of sight does not. `write`: something is to be
   * put in it, so neither does, and {@link projectStoreRefusal} has the reason; the
   * door of the write asks the guard again. `row`: the row comes back whatever its
   * switch says, for a caller that only compares ids. No default.
   */
  for: 'read' | 'write' | 'row';
  /** A tag for the log lines, e.g. `'doc-edit'`. */
  context?: string;
}

/**
 * Which store is the project's. The one answer to that question: the store the
 * project names (`officialMountPointId`, through {@link resolveOwnerStore}),
 * with its row, or the reason there is none. Never provisions, and never picks
 * a sibling: a project whose official store is missing, or cannot be
 * used for what is wanted, has no usable store, and the caller refuses ({@link projectStoreRefusal}) rather
 * than writing somewhere else.
 */
export async function resolveProjectStore(
  projectId: string | null | undefined,
  opts: ResolveProjectStoreOptions,
  repos: Pick<RepositoryContainer, 'characters' | 'projects' | 'groups' | 'docMountPoints'> = getRepositories(),
): Promise<ProjectStoreResolution> {
  const { for: wantedFor, context } = opts;
  const none = (status: ProjectStoreStatus, projectName: string | null = null): ProjectStoreResolution => ({
    store: null,
    status,
    mountPointId: null,
    storeName: null,
    projectName,
  });
  if (!projectId) return none('no-project');

  // The project scope has no per-user check and no archive flag.
  const owned = await resolveOwnerStore('project', projectId, repos, { archived: 'allow', context });
  if (!owned) {
    const project = await repos.projects.findByIdRaw(projectId);
    const status: ProjectStoreStatus = project ? 'unset' : 'no-project';
    logger.debug('[Reach] Project has no official store', { projectId, status, context });
    return none(status, project?.name ?? null);
  }

  const projectName = owned.owner.name;
  const mountPoint = await repos.docMountPoints.findById(owned.mountPointId);
  if (!mountPoint) {
    logger.warn('[Reach] Project names an official store that does not exist', {
      projectId,
      mountPointId: owned.mountPointId,
      context,
    });
    return { store: null, status: 'missing', mountPointId: owned.mountPointId, storeName: null, projectName };
  }
  if (storeIsFrozen(mountPoint)) {
    const status = storeMayBeRead(mountPoint) ? 'frozen' : 'out-of-sight';
    const handedOver = wantedFor === 'row' || (wantedFor === 'read' && status === 'frozen');
    logger.debug('[Reach] Project official store is switched off', {
      projectId,
      mountPointId: mountPoint.id,
      status,
      wantedFor,
      handedOver,
      context,
    });
    return {
      store: handedOver ? mountPoint : null,
      status,
      mountPointId: mountPoint.id,
      storeName: mountPoint.name,
      projectName,
    };
  }
  logger.debug('[Reach] Resolved project official store', {
    projectId,
    mountPointId: mountPoint.id,
    mountType: mountPoint.mountType,
    context,
  });
  return { store: mountPoint, status: 'ok', mountPointId: mountPoint.id, storeName: mountPoint.name, projectName };
}

/**
 * Why a project's store cannot be used, in one plain sentence that names the
 * store — for a tool error or an upload refusal. Null when there is nothing to
 * refuse: the store resolved, or the project names none (`unset`).
 */
export function projectStoreRefusal(resolution: ProjectStoreResolution): string | null {
  switch (resolution.status) {
    case 'frozen':
      return resolution.store
        ? null
        : `The project's document store "${resolution.storeName}" is frozen, so nothing can be put in it; unfreeze it in the Scriptorium first`;
    case 'out-of-sight':
      return resolution.store
        ? null
        : `The project's document store "${resolution.storeName}" is frozen and has not been opened here yet; check its folder and unfreeze it in the Scriptorium to use the project's files`;
    case 'missing':
      return `The project's document store (id ${resolution.mountPointId}) could not be found; the project's files have nowhere to go until it is restored or the project is given a new store`;
    case 'no-project':
      return 'The project could not be found';
    default:
      return null;
  }
}

// ============================================================================
// Group tier, kept grouped
// ============================================================================

/**
 * A character's group tier, one entry per group in membership order, each
 * with its official store first; a store shared by two groups is credited to
 * the first. `includeEmpty` keeps groups with no stores (a listing of the
 * character's groups, not a walk).
 */
export const groupMountsFor = resolveGroupMountsForCharacter;

/** A group-tier origin, in the shape the wardrobe and inventory both tag with. */
export interface GroupOrigin {
  scope: 'group';
  id: string;
  name: string;
}

/** Mount → the group it hangs in, for tagging a group-tier read. Keeps the tier's order. */
export function groupOriginMap(groups: readonly GroupMounts[]): Map<string, GroupOrigin> {
  const out = new Map<string, GroupOrigin>();
  for (const { group, mountPointIds } of groups) {
    for (const mountPointId of mountPointIds) {
      if (!out.has(mountPointId)) out.set(mountPointId, { scope: 'group', id: group.id, name: group.name });
    }
  }
  return out;
}

// ============================================================================
// A cast's reach
// ============================================================================

/**
 * The group stores a cast reaches: the groups named outright (in the order
 * given), then each character's groups in cast order, deduped, the first
 * claim kept. The caller decides who is in the cast.
 */
export async function castGroupMounts(
  characterIds: readonly string[],
  groupIds: readonly string[] = [],
): Promise<TierMounts> {
  const out = noMounts();
  const seen = new Set<string>();
  const add = ({ mountPointIds, unread }: TierMounts) => {
    out.unread.push(...unread);
    for (const id of mountPointIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      out.mountPointIds.push(id);
    }
  };
  for (const groupId of new Set(groupIds.filter(Boolean))) {
    add(await resolveMountPointIdsForGroup(groupId));
  }
  for (const characterId of new Set(characterIds.filter(Boolean))) {
    const { groups, unread } = await groupMountsFor(characterId);
    add({ mountPointIds: groups.flatMap((g) => g.mountPointIds), unread });
  }
  return out;
}

/** A cast's pool: the cast's vaults in the participant tier, and who owns each. */
export interface CastPool extends TieredMountPool {
  /** The live cast members' vaults, in cast order (a vault deduped into a scoped tier is absent). */
  castVaults: Array<{ characterId: string; mountPointId: string }>;
  /** The cast members that count: the caller's, not archived. */
  liveCharacterIds: string[];
}

/**
 * What a cast can reach, before or outside any one character's turn: every
 * live cast member's vault (participant tier), the groups named outright plus
 * the union of the cast's groups, the project's stores and Quilltap General.
 * There is no acting character, so `characterMountPointId` is null; flatten
 * with `includeParticipants: true`.
 *
 * An archived character is a tombstone and contributes nothing (never
 * `ensureCharacterVault` one here). A tier whose lookup fails is left out and
 * named in `unread`; a cast member who cannot be read is an unread participant.
 */
export async function resolveCastPool(opts: {
  userId: string;
  projectId?: string | null;
  characterIds: readonly string[];
  /** Groups named outright (a run launched from a group's page). */
  groupIds?: readonly string[];
}): Promise<CastPool> {
  const repos = getRepositories();
  const castIds = [...new Set(opts.characterIds.filter(Boolean))];

  // 1. Live cast vaults. Raw reads: only the vault pointer, owner and archive flag.
  const liveCharacterIds: string[] = [];
  const vaults: Array<{ characterId: string; mountPointId: string }> = [];
  const unread: UnreadTier[] = [];
  for (const characterId of castIds) {
    const character = await readForTier(unread, { tier: 'participant', ownerId: characterId }, () =>
      repos.characters.findByIdRaw(characterId));
    if (!character) continue;
    if (character.archivedAt) {
      logger.debug('[Reach] Archived cast member contributes nothing to the pool', { characterId });
      continue;
    }
    liveCharacterIds.push(characterId);
    if (character.characterDocumentMountPointId) {
      vaults.push({ characterId, mountPointId: character.characterDocumentMountPointId });
    }
  }

  // 2–4. Group, project and General tiers.
  const group = await castGroupMounts(liveCharacterIds, opts.groupIds ?? []);
  const project = await resolveProjectMountPointIds(opts.projectId ?? null);
  unread.push(...group.unread, ...project.unread);
  const globalMountPointId =
    (await readForTier(unread, { tier: 'general', ownerId: null }, getGeneralMountPointId)) ?? null;

  // 5. Scoped-tier dedup, then the cast vaults excluded from every scoped
  //    tier so each mount classifies into exactly one bucket.
  const deduped = dedupeTierTriple({
    characterMountPointId: null,
    groupMountPointIds: group.mountPointIds,
    projectMountPointIds: project.mountPointIds,
    globalMountPointId,
  });
  const excluded = new Set<string>([
    ...deduped.groupMountPointIds,
    ...deduped.projectMountPointIds,
    ...(deduped.globalMountPointId ? [deduped.globalMountPointId] : []),
  ]);
  const seen = new Set<string>();
  const castVaults = vaults.filter(({ mountPointId }) => {
    if (excluded.has(mountPointId) || seen.has(mountPointId)) return false;
    seen.add(mountPointId);
    return true;
  });

  const pool: CastPool = {
    ...deduped,
    participantMountPointIds: castVaults.map((v) => v.mountPointId),
    unread,
    castVaults,
    liveCharacterIds,
  };
  logger.debug('[Reach] Resolved cast pool', {
    castCount: castIds.length,
    liveCastCount: liveCharacterIds.length,
    namedGroupCount: opts.groupIds?.length ?? 0,
    participants: pool.participantMountPointIds.length,
    groups: pool.groupMountPointIds.length,
    projects: pool.projectMountPointIds.length,
    hasGlobal: !!pool.globalMountPointId,
    unread: pool.unread.length,
  });
  return pool;
}

// ============================================================================
// A pool, ordered
// ============================================================================

/** The tiers in precedence order, nearest first. */
const TIER_ORDER: readonly MountTier[] = ['character', 'participant', 'group', 'project', 'global'];

/**
 * A pool as a probe list, strongest first: tier by tier, and inside a tier in
 * the pool's own order (membership order for groups, the official store first
 * for the project). The first probe that answers wins. A reader that shadows
 * weakest-first reverses this. Participants are left out unless asked for.
 */
export function orderMounts(
  pool: TierLists,
  opts: { includeParticipants?: boolean } = {},
): Array<{ tier: MountTier; mountPointId: string }> {
  const byTier: Record<MountTier, readonly string[]> = {
    character: pool.characterMountPointId ? [pool.characterMountPointId] : [],
    participant: opts.includeParticipants ? pool.participantMountPointIds : [],
    group: pool.groupMountPointIds,
    project: pool.projectMountPointIds,
    global: pool.globalMountPointId ? [pool.globalMountPointId] : [],
  };
  const seen = new Set<string>();
  const ordered: Array<{ tier: MountTier; mountPointId: string }> = [];
  for (const tier of TIER_ORDER) {
    for (const mountPointId of byTier[tier]) {
      if (seen.has(mountPointId)) continue;
      seen.add(mountPointId);
      ordered.push({ tier, mountPointId });
    }
  }
  return ordered;
}

/** A knowledge tier: the mounts searched together and the literal-phrase boost they earn. */
export interface KnowledgeBucket {
  tier: 'character' | 'group' | 'project' | 'global';
  mountPointIds: string[];
  boost: number;
}

/**
 * A pool as the knowledge searches' tiers, nearest first, each with its
 * literal-phrase boost so a hit in a closer voice outranks the same hit
 * further out. `scope` narrows as the scriptorium search does;
 * `participantsAsCharacter` puts a cast pool's vaults where the character
 * tier would be (there is no acting character).
 */
export function bucketMounts(
  pool: TierLists,
  opts: { scope?: 'all' | 'character' | 'group' | 'project'; participantsAsCharacter?: boolean } = {},
): KnowledgeBucket[] {
  const scope = opts.scope ?? 'all';
  const want = (tier: 'character' | 'group' | 'project') => scope === 'all' || scope === tier;
  const buckets: KnowledgeBucket[] = [];
  if (want('character') && pool.characterMountPointId) {
    buckets.push({ tier: 'character', mountPointIds: [pool.characterMountPointId], boost: LITERAL_BOOST_CHARACTER });
  }
  if (want('character') && opts.participantsAsCharacter && pool.participantMountPointIds.length > 0) {
    buckets.push({ tier: 'character', mountPointIds: [...pool.participantMountPointIds], boost: LITERAL_BOOST_CHARACTER });
  }
  if (want('group') && pool.groupMountPointIds.length > 0) {
    buckets.push({ tier: 'group', mountPointIds: [...pool.groupMountPointIds], boost: LITERAL_BOOST_GROUP });
  }
  if (want('project') && pool.projectMountPointIds.length > 0) {
    buckets.push({ tier: 'project', mountPointIds: [...pool.projectMountPointIds], boost: LITERAL_BOOST_PROJECT });
  }
  if (scope === 'all' && pool.globalMountPointId) {
    buckets.push({ tier: 'global', mountPointIds: [pool.globalMountPointId], boost: LITERAL_BOOST_GLOBAL });
  }
  return buckets;
}

// ============================================================================
// Mount → owner
// ============================================================================

/** Whose store a mount is. */
export interface MountOwnerInfo {
  scope: OwnerScope;
  /** The character, project or group id; null for General. */
  ownerId: string | null;
  ownerName: string;
  /** True only for an archived character's vault. */
  archived: boolean;
  /** The raw character row, for a vault. */
  character?: ReachCharacterRow;
}

/**
 * The reverse question: which owner's store is this mount — General, a
 * character's vault, or a project's or group's *official* store — or null for
 * any other store (a linked store belongs to no one owner). Raw reads; the
 * caller filters (another user's or an archived character, say).
 */
export async function classifyMount(
  mountPointId: string,
  repos: Pick<RepositoryContainer, 'characters' | 'projects' | 'groups'> = getRepositories(),
): Promise<MountOwnerInfo | null> {
  return classify(mountPointId, {
    general: getGeneralMountPointId,
    character: (id) => repos.characters.findByStorePointerRaw(id),
    project: (id) => repos.projects.findByStorePointerRaw(id),
    group: (id) => repos.groups.findByStorePointerRaw(id),
  });
}

/**
 * {@link classifyMount} for a caller that does something to a store because it
 * belongs to no one (a conversion re-files a folder whose name would otherwise
 * be an owner's, #1164). Above, only the read of General's id throws; the
 * others answer null when they fail, so
 * there "could not read" is "no owner"; here a failed read throws, and null
 * means that every read was made and found nothing.
 *
 * @throws whatever a read threw
 */
export async function classifyMountOrThrow(
  mountPointId: string,
  repos: Pick<RepositoryContainer, 'characters' | 'projects' | 'groups'> = getRepositories(),
): Promise<MountOwnerInfo | null> {
  return classify(mountPointId, {
    general: getGeneralMountPointId,
    character: (id) => repos.characters.findByStorePointerRawOrThrow(id),
    project: (id) => repos.projects.findByStorePointerRawOrThrow(id),
    group: (id) => repos.groups.findByStorePointerRawOrThrow(id),
  });
}

/** The reads {@link classify} makes; the two callers differ only in what a failed one does. */
interface OwnerReads {
  general: () => Promise<string | null>;
  character: (mountPointId: string) => Promise<unknown>;
  project: (mountPointId: string) => Promise<{ id: string; name: string } | null>;
  group: (mountPointId: string) => Promise<{ id: string; name: string } | null>;
}

async function classify(mountPointId: string, reads: OwnerReads): Promise<MountOwnerInfo | null> {
  if (mountPointId === (await reads.general())) {
    return { scope: 'general', ownerId: null, ownerName: 'Quilltap General', archived: false };
  }
  const character = (await reads.character(mountPointId)) as ReachCharacterRow | null;
  if (character) {
    return {
      scope: 'character',
      ownerId: character.id,
      ownerName: character.name,
      archived: !!character.archivedAt,
      character,
    };
  }
  const project = await reads.project(mountPointId);
  if (project) return { scope: 'project', ownerId: project.id, ownerName: project.name, archived: false };
  const group = await reads.group(mountPointId);
  if (group) return { scope: 'group', ownerId: group.id, ownerName: group.name, archived: false };
  return null;
}
