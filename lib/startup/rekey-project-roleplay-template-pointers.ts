/**
 * Boot step: re-point projects at the built-in roleplay templates' fixed ids.
 *
 * The migration `rekey-built-in-roleplay-templates-v1` gave each built-in a
 * fixed id and re-pointed everything in the main database. A project's
 * `defaultRoleplayTemplateId` lives in its store's `properties.json`, which
 * only the store-backed repository writes safely, so the migration left its
 * old → new map in `instance_settings` for this step. It updates each project
 * that names an old id through `repos.projects.update`, then clears the map.
 *
 * Idempotent: with no map present it returns at once. The map is cleared only
 * when every project was looked at and every update landed. One whose row is
 * damaged or whose store cannot be used may name an old id, so it counts as an
 * error and the next boot tries again; a list that cannot be read throws, and
 * the map stays.
 *
 * @module startup/rekey-project-roleplay-template-pointers
 */

import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { skippedIds } from '@/lib/database/repositories/every-row';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { dataChangeCheck } from '@/lib/instance-settings/data-changes';
import { deleteInstanceSettingSync, readInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('Startup:RekeyProjectRoleplayTemplates');

/** Written by the migration; must match `BUILT_IN_REKEYS_SETTING_KEY` there. */
const REKEYS_SETTING_KEY = 'builtInRoleplayTemplateRekeys';

export interface ProjectTemplateRekeyResult {
  scanned: number;
  updated: number;
  errors: number;
}

function readRekeys(): Record<string, string> | null {
  try {
    const value = readInstanceSettingTextSync(REKEYS_SETTING_KEY);
    if (value === null) return null;
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string>) : null;
  } catch (err) {
    logger.warn('Failed to read the built-in template re-key map; leaving it for the next boot', {
      error: getErrorMessage(err),
    });
    return null;
  }
}

function clearRekeys(): void {
  deleteInstanceSettingSync(REKEYS_SETTING_KEY);
}

/** @throws when the projects cannot be read; the map is then as it was */
export async function rekeyProjectRoleplayTemplatePointers(): Promise<ProjectTemplateRekeyResult> {
  const result: ProjectTemplateRekeyResult = { scanned: 0, updated: 0, errors: 0 };
  const sameData = dataChangeCheck();
  const rekeys = readRekeys();
  if (!rekeys) return result;

  const repos = getRepositories();
  const { rows: projects, skipped } = await repos.projects.readEvery();
  result.scanned = projects.length + skipped.length;
  result.errors = skipped.length;
  logger.debug('Re-pointing projects at the built-in roleplay templates\' fixed ids', {
    projects: projects.length,
    unread: skipped.length,
    rekeys: Object.keys(rekeys).length,
  });
  if (skipped.length > 0) {
    logger.warn('Some projects could not be read, so the built-in template re-key map is kept for the next boot', {
      unread: skipped.length,
      projectIds: skippedIds(skipped).slice(0, 20),
    });
  }

  for (const project of projects) {
    const current = project.defaultRoleplayTemplateId;
    if (!current || !rekeys[current]) continue;
    try {
      await repos.projects.update(project.id, { defaultRoleplayTemplateId: rekeys[current] });
      result.updated++;
    } catch (err) {
      // Counted also when the project's store takes no write: the map is kept, and a later start tries again.
      result.errors++;
      logger[isStoreShut(err) ? 'debug' : 'warn']('Failed to re-point a project at a built-in roleplay template', {
        projectId: project.id,
        error: getErrorMessage(err),
      });
    }
  }

  // A restore that landed meanwhile brought projects and a map of its own.
  if (!sameData()) logger.info('The data was replaced while projects were re-pointed; the re-key map is left for the next boot');
  else if (result.errors === 0) clearRekeys();
  logger.info('Project roleplay template pointers re-keyed', { ...result });
  return result;
}
