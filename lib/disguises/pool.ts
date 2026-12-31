/**
 * Disguise Pool — the disguises the operator may put on one character.
 *
 * Four tiers in order, **the wearer's own vault > their groups' stores > the
 * project's stores > Quilltap General**, through the forward walk
 * (`resolveTieredMountPool`, `roster: 'open'`, `outOfSight: 'drop'`: the
 * project roster is not consulted and a store that is out of sight is left out). Archived
 * disguises are dropped.
 *
 * **Not shadowed.** This is a picker for the operator, not a lookup: two
 * disguises of one name on different shelves are both listed, each tagged with
 * its shelf (`origin`), its store and its file, so the operator can tell them
 * apart and a wearing can record exactly which file it took.
 *
 * Server-only.
 *
 * @module lib/disguises/pool
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { groupMountsFor, groupOriginMap } from '@/lib/mount-index/reach';
import { resolveTieredMountPool } from '@/lib/mount-index/tiered-mount-pool';
import { readTiers, type TierSpec, type UnreadSource } from '@/lib/mount-index/item-tiers';
import { scanDisguiseFolder } from '@/lib/disguises/vault-readers';
import { GENERAL_DISGUISE_ORIGIN, type DisguiseLocation } from '@/lib/disguises/location';
import { DISGUISES_FOLDER, type DisguiseOrigin, type DisguiseRecord, type DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { getErrorMessage } from '@/lib/error-utils';

/** A disguise with the shelf, store and file it was read from. Every pool entry carries all three. */
export type PooledDisguise = DisguiseRecord & { origin: DisguiseOrigin; mountPointId: string; path: string };

/** What one wearer can be given, nearest shelf first. */
export interface DisguisePool {
  /** Live disguises in tier order (own, groups, project, General); within a tier, strongest store first. Never shadowed. */
  disguises: readonly PooledDisguise[];
  /** What may be missing because a read failed (a `warn` in the log): a store's disguises, or a tier whose stores could not be listed. */
  unread: readonly UnreadSource[];
}

/** One tier: its stores strongest first, each record tagged with its shelf and file. */
function disguiseTier(
  mountPointIds: readonly string[],
  originOf: (mountPointId: string) => DisguiseOrigin,
): TierSpec<PooledDisguise> {
  return {
    mountPointIds,
    read: async (mountPointId) => {
      const scan = await scanDisguiseFolder(mountPointId);
      return scan.records.map((record) => ({
        ...record,
        origin: originOf(mountPointId),
        mountPointId,
        path: scan.pathById.get(record.id) ?? `${DISGUISES_FOLDER}/${record.fileStem ?? record.id}.md`,
      }));
    },
  };
}

async function characterOrigin(
  repos: Pick<RepositoryContainer, 'characters'>,
  characterId: string,
): Promise<DisguiseOrigin> {
  try {
    const character = await repos.characters.findByIdRaw(characterId);
    return { scope: 'character', id: characterId, name: character?.name ?? '' };
  } catch (error) {
    logger.warn('[DisguisePool] Character name lookup failed', {
      characterId,
      context: 'disguises',
      error: getErrorMessage(error),
    });
    return { scope: 'character', id: characterId, name: '' };
  }
}

async function projectOrigin(
  repos: Partial<Pick<RepositoryContainer, 'projects'>>,
  projectId: string | null,
): Promise<DisguiseOrigin> {
  let name = 'Project';
  if (projectId && repos.projects) {
    try {
      name = (await repos.projects.findById(projectId))?.name || name;
    } catch (error) {
      logger.warn('[DisguisePool] Project name lookup failed', {
        projectId,
        context: 'disguises',
        error: getErrorMessage(error),
      });
    }
  }
  return { scope: 'project', id: projectId, name };
}

/**
 * Load the disguises one character can be given: their own vault, their
 * groups' stores, the project's stores and General, archived dropped, not
 * shadowed. What could not be read is in `unread`.
 */
export async function loadDisguisePool(
  characterId: string,
  opts: { projectId?: string | null; repos?: Pick<RepositoryContainer, 'characters'> & Partial<Pick<RepositoryContainer, 'projects'>> } = {},
): Promise<DisguisePool> {
  const repos = opts.repos ?? getRepositories();
  const projectId = opts.projectId ?? null;
  const [tiers, groups, ownTag, projectTag] = await Promise.all([
    resolveTieredMountPool({ characterId, projectId }, { roster: 'open', outOfSight: 'drop' }),
    groupMountsFor(characterId),
    characterOrigin(repos, characterId),
    projectOrigin(repos, projectId),
  ]);
  const groupOrigins = groupOriginMap(groups.groups);
  const read = await readTiers('disguises', [
    disguiseTier(tiers.characterMountPointId ? [tiers.characterMountPointId] : [], () => ownTag),
    disguiseTier(tiers.groupMountPointIds, (mp) => groupOrigins.get(mp) ?? { scope: 'group', id: null, name: 'Group' }),
    disguiseTier(tiers.projectMountPointIds, () => projectTag),
    disguiseTier(tiers.globalMountPointId ? [tiers.globalMountPointId] : [], () => GENERAL_DISGUISE_ORIGIN),
  ]);
  const disguises = read.layers.flat().filter((disguise) => !disguise.archivedAt);
  const [own, group, project, general] = read.layers;
  const unread = [...tiers.unread, ...read.unread];
  logger.debug('[DisguisePool] Loaded disguise pool', {
    characterId,
    projectId,
    tiersRead: {
      own: !!tiers.characterMountPointId,
      groups: tiers.groupMountPointIds.length,
      project: tiers.projectMountPointIds.length,
      general: !!tiers.globalMountPointId,
    },
    ownCount: own.length,
    groupCount: group.length,
    projectCount: project.length,
    generalCount: general.length,
    kept: disguises.length,
    unread: unread.length,
    op: 'pool',
    context: 'disguises',
  });
  return { disguises, unread };
}

/** Tag a shelf's record for the wire. */
export function withOrigin(location: DisguiseLocation, record: DisguiseRecord): DisguiseWithOrigin {
  return { ...record, origin: location.origin, mountPointId: location.mountPointId };
}
