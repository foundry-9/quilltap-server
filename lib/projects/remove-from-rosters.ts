/**
 * Taking a deleted character off the roster of every project. Server-only.
 *
 * @module lib/projects/remove-from-rosters
 */

import { getErrorMessage } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { forEachRow } from '@/lib/utils/for-each-row';
import { idsInText } from '@/lib/utils/ids-in-text';
import { PROJECT_PROPERTIES_JSON_PATH } from './project-store/schema';

const LOG_CONTEXT = 'projects.remove-from-rosters';

/**
 * Answers how many rosters changed. Only a project whose `properties.json` names
 * the character is read and written, each by itself: one whose settings are
 * damaged, or whose store takes no write, is logged and keeps the id, and the
 * others go on.
 *
 * @throws when the projects or their files cannot be read
 */
export async function removeFromRosters(
  characterId: string,
  repos: Pick<RepositoryContainer, 'projects' | 'docMountDocuments'>,
): Promise<number> {
  const projects = await repos.projects.findNamesAndStores();
  const stores = projects.flatMap(({ storeId }) => storeId ?? []);
  const naming = new Set((await repos.docMountDocuments.findManyByMountPointsAndPath(stores, PROJECT_PROPERTIES_JSON_PATH))
    .filter(({ content }) => idsInText(content).has(characterId.toLowerCase()))
    .map(({ mountPointId }) => mountPointId));

  let changed = 0;
  let failed = 0;
  await forEachRow(projects.filter(({ storeId }) => storeId !== null && naming.has(storeId)), async ({ id }) => {
    try {
      // Read again just before the write, which replaces the whole roster. Strictly:
      // a project that cannot be read still names the character.
      const project = await withStrictRepositoryFailures(() => repos.projects.findById(id));
      if (!project) return;
      const characterRoster = project.characterRoster.filter((member) => member.toLowerCase() !== characterId.toLowerCase());
      if (characterRoster.length === project.characterRoster.length) return;
      if (await repos.projects.update(id, { characterRoster })) changed += 1;
    } catch (error) {
      failed += 1;
      logger.warn('A deleted character could not be taken off the roster of a project', {
        context: LOG_CONTEXT, characterId, projectId: id, error: getErrorMessage(error),
      });
    }
  });
  logger.debug('Took a deleted character off the rosters of projects', {
    context: LOG_CONTEXT, characterId, projects: projects.length, naming: naming.size, changed, failed,
  });
  return changed;
}
