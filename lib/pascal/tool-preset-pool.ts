/**
 * Custom-tool run presets — where they are found.
 *
 * A preset (`Tools/{toolname}.{preset}.settings.json`, naming contract in
 * `./tool-presets.ts`) is found by the same walk that finds definitions: the
 * invoker's own vault, then their groups' stores, then the project's, then
 * Quilltap General, nearest first. A nearer preset of the same name shadows a
 * farther one, exactly as a nearer `.tool.json` shadows a farther definition.
 * A personal "aggressive" therefore overrides the table's shared one without
 * touching it.
 *
 * The walk also names every store in that order as a place a preset may be
 * filed, so the run dialog can offer a save destination without re-deriving
 * the tiers on the client.
 *
 * Fresh on every call, for the same reason the roster is (see the freshness
 * note atop `./custom-tools.ts`): the files live in stores the user edits.
 */

import { storeIsFrozen } from '@/lib/mount-index/capabilities';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { resolveTieredMountPool, type MountTier } from '@/lib/mount-index/tiered-mount-pool';
import { unreadTierName } from '@/lib/mount-index/unread-tier';
import { listToolsFolderFiles, orderedMounts } from './custom-tools';
import { parsePresetFromPath } from './tool-presets';
import { compareTitles } from '@/lib/utils/title-sort';

const CONTEXT = 'pascal.tool-preset-pool';

/** A store a preset may be read from or filed in. */
export interface ToolPresetStore {
  tier: MountTier;
  mountPointId: string;
  mountName: string;
}

/** One preset that won its name, with the store it came from. */
export interface ToolPreset extends ToolPresetStore {
  /** The preset name — the `{preset}` segment of the filename. */
  name: string;
  /** Vault-relative path of the file in its store. */
  path: string;
  /** Farther stores holding a preset of the same name, nearest first. */
  shadows: ToolPresetStore[];
}

export interface ToolPresetPool {
  /** The winning preset per name, sorted by name. */
  presets: ToolPreset[];
  /** Every store on the walk that is not frozen, nearest first — the save destinations. */
  stores: ToolPresetStore[];
  /**
   * Where presets may be missing: a store whose `Tools/` folder could not be
   * listed, or a tier whose stores could not be (no `mountPointId`).
   */
  unread: Array<Omit<ToolPresetStore, 'mountPointId'> & { mountPointId: string | null; reason: string }>;
}

/** Whose walk, and for which tool. */
export interface ToolPresetPoolContext {
  userId: string;
  characterId?: string | null;
  characterMountPointId?: string | null;
  projectId?: string | null;
  toolName: string;
}

/**
 * Resolve one tool's presets for one invoker. Never throws: a store that will
 * not list is reported in `unread` and skipped, so one broken folder does not
 * take every other preset with it.
 */
export async function resolveToolPresetPool(ctx: ToolPresetPoolContext): Promise<ToolPresetPool> {
  // Same pool, same options as `resolveCustomToolRoster`: no participant tier,
  // since another character's vault is theirs alone.
  const pool = await resolveTieredMountPool(
    {
      userId: ctx.userId,
      characterId: ctx.characterId ?? null,
      characterMountPointId: ctx.characterMountPointId ?? null,
      projectId: ctx.projectId ?? null,
    },
    { roster: 'open', outOfSight: 'drop' },
  );

  const repos = getRepositories();
  const byName = new Map<string, ToolPreset>();
  const stores: ToolPresetStore[] = [];
  const unread: ToolPresetPool['unread'] = pool.unread.map((source) => ({
    tier: source.tier === 'general' ? 'global' : source.tier,
    mountPointId: null,
    mountName: unreadTierName(source),
    reason: source.error,
  }));

  for (const { tier, mountPointId } of orderedMounts(pool)) {
    let mount: Awaited<ReturnType<typeof repos.docMountPoints.findById>>;
    try {
      mount = await repos.docMountPoints.findById(mountPointId);
    } catch (error) {
      if (!isUnreadableError(error)) throw error;
      logger.warn('A store could not be read for its presets', { context: CONTEXT, mountPointId, error: getErrorMessage(error) });
      unread.push({ tier, mountPointId, mountName: mountPointId, reason: publicErrorMessage(error) });
      continue;
    }
    if (!mount) continue;

    const store: ToolPresetStore = { tier, mountPointId, mountName: mount.name };
    if (!storeIsFrozen(mount)) stores.push(store);

    let paths: string[];
    try {
      paths = await listToolsFolderFiles(mount);
    } catch (error) {
      logger.warn('Preset listing failed for store', {
        context: CONTEXT,
        mountPointId,
        mountName: mount.name,
        error: getErrorMessage(error),
      });
      unread.push({ ...store, reason: publicErrorMessage(error) });
      continue;
    }

    for (const relativePath of paths) {
      const name = parsePresetFromPath(ctx.toolName, relativePath);
      if (name === null) continue;

      const nearer = byName.get(name);
      if (nearer) {
        nearer.shadows.push(store);
        continue;
      }
      byName.set(name, { ...store, name, path: relativePath, shadows: [] });
    }
  }

  const presets = [...byName.values()].sort((a, b) => compareTitles(a.name, b.name));

  logger.debug('Tool presets resolved', {
    context: CONTEXT,
    toolName: ctx.toolName,
    characterId: ctx.characterId ?? null,
    stores: stores.length,
    presets: presets.length,
    shadowed: presets.reduce((n, p) => n + p.shadows.length, 0),
    unread: unread.length,
  });

  return { presets, stores, unread };
}
