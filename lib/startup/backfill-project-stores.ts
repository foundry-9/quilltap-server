/**
 * Project Store Backfill
 *
 * On server startup, ensures every Project has a populated official document
 * store — the store the project-store overlay reads from. Mirrors
 * `backfillCharacterVaults()`.
 *
 * For each project:
 *   1. Ensure `officialMountPointId` points at a real store (`ensureOwnerOfficialStore`).
 *   2. If the store has no `properties.json`, populate all four overlay files
 *      (`description.md` / `instructions.md` / `state.json` / `properties.json`)
 *      from the raw row via `writeProjectStoreManagedFields`.
 *
 * This is the self-heal for imports and any project that slipped through the
 * cutover migration (e.g. a blocked migration that left some projects without
 * files while the columns still exist). It is the safety net behind the
 * "no column-aware fallback" read overlay: the cutover migration populates
 * files authoritatively before serving; this catches the stragglers.
 *
 * IMPORTANT: reads via `findAllRaw()` — the overlay would throw/drop the very
 * storeless projects we're here to heal. The raw row carries the legacy column
 * values pre-cutover, so the populator writes real data; post-cutover the
 * columns are gone and only defaults remain (restore from backup for lost data).
 *
 * Because that populate step is destructive post-cutover, step 2 fires only on
 * a genuinely absent `properties.json`. `readProjectStoreProperties` throws for
 * a store that exists but is unreadable, which routes to the per-project catch
 * and leaves the files alone — healing a project we merely failed to read would
 * flatten its settings, description, instructions, and state to defaults.
 *
 * Idempotent: projects whose store already has `properties.json` are skipped.
 * Per-project failures are logged and do not stop the remainder of the run.
 *
 * @module startup/backfill-project-stores
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';
import {
  writeProjectStoreManagedFields,
  readProjectStoreProperties,
} from '@/lib/projects/project-store/write-overlay';
import { getErrorMessage } from '@/lib/error-utils';
import { forEachRow } from '@/lib/utils/for-each-row';

const logger = createServiceLogger('Startup:ProjectStoreBackfill');

export interface ProjectStoreBackfillResult {
  scanned: number;
  storesCreated: number;
  filesPopulated: number;
  alreadyPopulated: number;
  errors: number;
}

export async function backfillProjectStores(): Promise<ProjectStoreBackfillResult> {
  const result: ProjectStoreBackfillResult = {
    scanned: 0,
    storesCreated: 0,
    filesPopulated: 0,
    alreadyPopulated: 0,
    errors: 0,
  };

  const repos = getRepositories();
  const projects = await repos.projects.findAllRaw();
  result.scanned = projects.length;

  const { startupProgress } = await import('@/lib/startup/progress');
  startupProgress.setCurrent('subsystem:project-store-backfill:start', {
    detail: `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`,
  });

  logger.info('Project store backfill scanning', { total: projects.length });

  await forEachRow(projects, async (project, index) => {
    startupProgress.setSubProgress([
      { current: index + 1, total: projects.length, unit: 'projects' },
    ]);
    try {
      const ensured = await ensureOwnerOfficialStore('project', project.id, project.name);
      if (!ensured) {
        result.errors++;
        logger.warn('Project store backfill: could not ensure store', {
          projectId: project.id,
          name: project.name,
        });
        return;
      }
      if (ensured.created) {
        result.storesCreated++;
      }
      const mountPointId = ensured.mountPointId;
      // Throws when properties.json exists but can't be read or parsed, so a
      // transient store failure lands in the catch below (logged, counted,
      // project skipped) instead of being mistaken for "never populated" —
      // which would overwrite all four files with the raw row's defaults.
      const existingProps = await readProjectStoreProperties(mountPointId, project.id);
      if (existingProps) {
        result.alreadyPopulated++;
      } else if (!(await storeTakesWrites(mountPointId, 'startup.backfillProjectStores'))) {
        logger.debug('Project store backfill: a store that takes no write waits for a later start', { projectId: project.id, mountPointId });
      } else {
        // Populate from the raw row. ensureOwnerOfficialStore may have just
        // set officialMountPointId on the row, so point the writer at it.
        await writeProjectStoreManagedFields(mountPointId, {
          ...project,
          officialMountPointId: mountPointId,
        });
        result.filesPopulated++;
      }
    } catch (err) {
      result.errors++;
      logger.error('Failed to backfill project store', {
        projectId: project.id,
        name: project.name,
        error: getErrorMessage(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
  });

  logger.info('Project store backfill complete', result);
  startupProgress.publish({
    rawLabel: 'subsystem:project-store-backfill:complete',
    detail: `${result.filesPopulated} populated, ${result.storesCreated} stores created${result.errors > 0 ? `, ${result.errors} errors` : ''}`,
    level: result.errors > 0 ? 'warn' : 'info',
  });
  startupProgress.setSubProgress(null);
  return result;
}
