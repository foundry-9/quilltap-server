/**
 * Atlas Pool — the entries one character can reach, and the entries a chat's
 * present cast can reach between them.
 *
 * Four tiers in precedence order, **character > group > project > general**:
 * the character's own vault, the stores of every group they belong to, the
 * project's stores, and Quilltap General. Archived entries are dropped per
 * tier *before* shadowing, so an archived personal entry never hides a shared
 * one. Shadowing is by canonical name, case-insensitively: a character's own
 * "Convertible" replaces the project's for that character. Inside a tier the
 * earlier mount wins (`orderMounts` order, as `reach.ts` settles it).
 *
 * The project roster is not consulted (atlas spec §2): the project's Atlas is
 * the world of the chat.
 *
 * Server-only.
 *
 * @module lib/atlas/pool
 */

import { logger } from '@/lib/logger';
import { castGroupMounts, groupMountsFor, groupOriginMap } from '@/lib/mount-index/reach';
import { resolveProjectMountPointIds } from '@/lib/mount-index/tiered-mount-pool';
import { readAtlasRecords } from '@/lib/atlas/vault-readers';
import { generalTierMounts, readTiers, shadowLayers, type TierSpec, type UnreadSource } from '@/lib/mount-index/item-tiers';
import { noMounts, readForTier, type TierMounts, type UnreadTier } from '@/lib/mount-index/unread-tier';
import { foldItemName } from '@/lib/mount-index/item-rules';
import { GENERAL_ATLAS_ORIGIN, type AtlasLocation } from '@/lib/atlas/location';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { AtlasEntryWithOrigin, AtlasOrigin, AtlasRecord } from '@/lib/schemas/atlas.types';
import { isParticipantPresent, type ParticipantStatus } from '@/lib/schemas/chat.types';
import { getErrorMessage } from '@/lib/error-utils';

/** An entry with the tier it was read from. Every pool entry carries both. */
export type PooledAtlasEntry = AtlasRecord & { origin: AtlasOrigin; mountPointId: string };

/** What one pool or view holds, strongest first. */
export interface AtlasPool {
  /** Live entries, shadowed by canonical name, strongest tier first. */
  entries: readonly PooledAtlasEntry[];
  /** How many live entries a stronger one hid. */
  shadowedCount: number;
  /**
   * What may be missing because a read failed: a store's entries, or a tier
   * whose stores could not be listed. Readers here only look things up, so
   * they go on; a failure is a `warn` in the log.
   */
  unread: readonly UnreadSource[];
}

const nameKey = foldItemName;

/**
 * Shadow layers given strongest first: archived dropped per layer, then the
 * first entry to claim a canonical name keeps it. Pure.
 */
export function shadowAtlasLayers(
  layers: readonly (readonly PooledAtlasEntry[])[],
  unread: readonly UnreadSource[] = [],
): AtlasPool {
  const { byKey, shadowedCount } = shadowLayers(
    layers.map((layer) => layer.filter((entry) => !entry.archivedAt)),
    (entry) => nameKey(entry.name),
  );
  return { entries: Array.from(byKey.values()), shadowedCount, unread };
}

/** One tier: its mounts strongest first, each record tagged with its origin. */
function atlasTier(
  { mountPointIds, unread }: TierMounts,
  originOf: (mountPointId: string) => AtlasOrigin,
  opts?: { openToCharacters: boolean },
): TierSpec<PooledAtlasEntry> {
  return {
    mountPointIds,
    unread,
    read: async (mountPointId) =>
      (await readAtlasRecords(mountPointId, opts)).map((record) => ({ ...record, origin: originOf(mountPointId), mountPointId })),
  };
}

async function projectOrigin(
  repos: Partial<Pick<RepositoryContainer, 'projects'>>,
  projectId: string | null,
): Promise<AtlasOrigin> {
  let name = 'Project';
  if (projectId && repos.projects) {
    try {
      name = (await repos.projects.findByIdRaw(projectId))?.name || name;
    } catch (error) {
      logger.warn('[AtlasPool] Project name lookup failed', {
        projectId,
        context: 'atlas',
        error: getErrorMessage(error),
      });
    }
  }
  return { scope: 'project', id: projectId, name };
}

/** A tier's stores without those a stronger tier already has. */
const without = (tier: TierMounts, taken: (mountPointId: string) => boolean): TierMounts => ({
  mountPointIds: tier.mountPointIds.filter((mp) => !taken(mp)),
  unread: tier.unread,
});

/** A character's own vault and origin; no mount for none (or an archived character), or for one that cannot be read. */
async function ownTierOf(
  repos: Pick<RepositoryContainer, 'characters'>,
  characterId: string,
): Promise<{ mounts: TierMounts; origin: AtlasOrigin }> {
  const unread: UnreadTier[] = [];
  const character = await readForTier(unread, { tier: 'character', ownerId: characterId }, () =>
    repos.characters.findByIdRaw(characterId));
  const mountPointId = character?.archivedAt ? null : character?.characterDocumentMountPointId;
  return {
    mounts: { mountPointIds: mountPointId ? [mountPointId] : [], unread },
    origin: { scope: 'character', id: characterId, name: character?.name ?? '' },
  };
}

/**
 * Load one character's Atlas pool: own vault, groups, the project's stores and
 * General, shadowed. A tier that cannot be read is in `unread`. It is what the character is told, so an
 * entry whose file is closed to characters is left out, before it can shadow another.
 */
export async function loadAtlasPool(
  repos: Pick<RepositoryContainer, 'characters'> & Partial<Pick<RepositoryContainer, 'projects'>>,
  opts: { characterId: string; projectId?: string | null },
): Promise<AtlasPool> {
  const { characterId } = opts;
  const projectId = opts.projectId ?? null;
  const [own, groups, projectMounts, generalTier, projectTag] = await Promise.all([
    ownTierOf(repos, characterId),
    groupMountsFor(characterId),
    resolveProjectMountPointIds(projectId),
    generalTierMounts(),
    projectOrigin(repos, projectId),
  ]);
  const groupOrigins = groupOriginMap(groups.groups);
  const ownMounts = own.mounts.mountPointIds;
  const open = { openToCharacters: true };
  const read = await readTiers('atlas', [
    atlasTier(own.mounts, () => own.origin, open),
    atlasTier({ mountPointIds: Array.from(groupOrigins.keys()), unread: groups.unread }, (mp) => groupOrigins.get(mp) as AtlasOrigin, open),
    atlasTier(without(projectMounts, (mp) => ownMounts.includes(mp)), () => projectTag, open),
    atlasTier(generalTier, () => GENERAL_ATLAS_ORIGIN, open),
  ]);
  const [ownLayer, groupLayer, projectLayer, generalLayer] = read.layers;
  const pool = shadowAtlasLayers(read.layers, read.unread);
  logger.debug('[AtlasPool] Loaded atlas pool', {
    characterId,
    projectId,
    tiersRead: { own: ownMounts.length > 0, groups: groupOrigins.size, project: projectMounts.mountPointIds.length, general: generalTier.mountPointIds.length > 0 },
    ownCount: ownLayer.length,
    groupCount: groupLayer.length,
    projectCount: projectLayer.length,
    generalCount: generalLayer.length,
    kept: pool.entries.length,
    shadowed: pool.shadowedCount,
    unread: pool.unread.length,
    op: 'pool',
    context: 'atlas',
  });
  return pool;
}

/** What {@link loadCastAtlasView} needs of a chat. */
export interface AtlasViewChat {
  id: string;
  projectId?: string | null;
  participants?: ReadonlyArray<{ characterId?: string | null; status?: ParticipantStatus | null; type?: string }>;
}

/**
 * The cast view: the entries the chat's present seats reach between them, for
 * pictures and chips. Strongest first: each present seat's vault in
 * participant order, then the cast's groups, then the project, then General;
 * shadowed by canonical name, so of two seats each with their own
 * "Convertible" the earlier seat's wins.
 */
export async function loadCastAtlasView(
  repos: Pick<RepositoryContainer, 'characters'> & Partial<Pick<RepositoryContainer, 'projects'>>,
  opts: { chat: AtlasViewChat },
): Promise<AtlasPool> {
  const { chat } = opts;
  const characterIds: string[] = [];
  for (const participant of chat.participants ?? []) {
    if (!participant.characterId) continue;
    if (participant.status && !isParticipantPresent(participant.status)) continue;
    if (!characterIds.includes(participant.characterId)) characterIds.push(participant.characterId);
  }
  return loadAtlasViewFor(repos, { characterIds, projectId: chat.projectId ?? null, chatId: chat.id });
}

/**
 * The view for a set of characters and a project (strongest first as
 * {@link loadCastAtlasView}). With no characters it is the project plus
 * General — what an image call with no chat reads.
 */
export async function loadAtlasViewFor(
  repos: Pick<RepositoryContainer, 'characters'> & Partial<Pick<RepositoryContainer, 'projects'>>,
  opts: { characterIds: readonly string[]; projectId?: string | null; chatId?: string | null },
): Promise<AtlasPool> {
  const projectId = opts.projectId ?? null;
  const ownTiers = await Promise.all(opts.characterIds.map((id) => ownTierOf(repos, id)));
  const ownMounts = new Set(ownTiers.flatMap((own) => own.mounts.mountPointIds));
  const [groupMounts, projectMounts, generalTier, projectTag, groupsByCharacter] = await Promise.all([
    opts.characterIds.length > 0 ? castGroupMounts(opts.characterIds) : noMounts(),
    resolveProjectMountPointIds(projectId),
    generalTierMounts(),
    projectOrigin(repos, projectId),
    Promise.all(opts.characterIds.map((id) => groupMountsFor(id))),
  ]);
  const groupOrigins = groupOriginMap(groupsByCharacter.flatMap(({ groups }) => groups));
  const groupOnly = without(groupMounts, (mp) => ownMounts.has(mp));
  const projectOnly = without(projectMounts, (mp) => ownMounts.has(mp) || groupOnly.mountPointIds.includes(mp));
  const read = await readTiers('atlas', [
    ...ownTiers.map((own) => atlasTier(own.mounts, () => own.origin)),
    atlasTier(groupOnly, (mp) => groupOrigins.get(mp) ?? { scope: 'group', id: null, name: 'Group' }),
    atlasTier(projectOnly, () => projectTag),
    atlasTier(generalTier, () => GENERAL_ATLAS_ORIGIN),
  ]);
  const view = shadowAtlasLayers(read.layers, read.unread);
  logger.debug('[AtlasPool] Loaded cast atlas view', {
    chatId: opts.chatId ?? null,
    projectId,
    seats: opts.characterIds.length,
    vaults: ownMounts.size,
    groupMounts: groupOnly.mountPointIds.length,
    projectMounts: projectOnly.mountPointIds.length,
    kept: view.entries.length,
    shadowed: view.shadowedCount,
    unread: view.unread.length,
    op: 'cast-view',
    context: 'atlas',
  });
  return view;
}

/**
 * What else is reachable from a location, for the editor's overlap notices:
 * a character's whole pool (without a project), a shared tier itself plus
 * General, General alone. Unshadowed — the notices want every holder.
 */
export async function loadAtlasPoolForLocation(
  repos: Pick<RepositoryContainer, 'characters'> & Partial<Pick<RepositoryContainer, 'projects'>>,
  location: AtlasLocation,
): Promise<PooledAtlasEntry[]> {
  const tag = (records: readonly AtlasRecord[], origin: AtlasOrigin, mountPointId: string): PooledAtlasEntry[] =>
    records.filter((r) => !r.archivedAt).map((r) => ({ ...r, origin, mountPointId }));
  if (location.characterId) {
    const groupTier = await groupMountsFor(location.characterId);
    const groups = groupOriginMap(groupTier.groups);
    const generalTier = await generalTierMounts();
    const [own, shared] = await Promise.all([
      location.readEntries(false).then((records) => tag(records, location.origin, location.mountPointId)),
      readTiers('atlas', [
        atlasTier({ mountPointIds: Array.from(groups.keys()), unread: groupTier.unread }, (mp) => groups.get(mp) as AtlasOrigin),
        atlasTier(generalTier, () => GENERAL_ATLAS_ORIGIN),
      ]),
    ]);
    return [own, ...shared.layers].flat().filter((entry) => !entry.archivedAt);
  }
  const own = tag(await location.readEntries(false), location.origin, location.mountPointId);
  if (location.scope === 'general') return own;
  const generalTier = await generalTierMounts();
  const general = (
    await readTiers('atlas', [atlasTier(generalTier, () => GENERAL_ATLAS_ORIGIN)])
  ).layers[0];
  return [...own, ...general.filter((entry) => !entry.archivedAt)];
}

/** Tag a tier's records for the wire. */
export function withOrigin(location: AtlasLocation, record: AtlasRecord): AtlasEntryWithOrigin {
  return { ...record, origin: location.origin, mountPointId: location.mountPointId };
}
