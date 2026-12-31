/**
 * Which projects show a stored picture as a background: what a delete asks
 * before it takes the picture. Server-only.
 *
 * @module lib/projects/shown-pictures
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { idsInText } from '@/lib/utils/ids-in-text';
import { PROJECT_PROPERTIES_JSON_PATH } from './project-store/schema';

const LOG_CONTEXT = 'projects.shown-pictures';

export interface ProjectsShowing {
  /** The asked pictures that some project names. */
  shown: Set<string>;
  /** What to call each project with no settings to be found: any of them may show any picture. */
  unread: string[];
}

/**
 * Read from the text of each project's `properties.json`. Every id in it
 * counts, so a project whose settings are damaged still shows the pictures its
 * text names, and does not cast doubt on the others.
 *
 * @throws when the projects or their files cannot be read
 */
export async function findProjectsShowing(
  linkIds: readonly string[],
  repos: Pick<RepositoryContainer, 'projects' | 'docMountDocuments'>,
): Promise<ProjectsShowing> {
  const projects = await repos.projects.findNamesAndStores();
  const stores = projects.flatMap(({ storeId }) => storeId ?? []);
  const settings = new Map((await repos.docMountDocuments.findManyByMountPointsAndPath(stores, PROJECT_PROPERTIES_JSON_PATH))
    .map(({ mountPointId, content }) => [mountPointId, content]));

  const wanted = new Set(linkIds);
  const shown = new Set<string>();
  const unread: string[] = [];
  for (const { id, name, storeId } of projects) {
    const text = storeId ? settings.get(storeId) : undefined;
    if (!text) {
      logger.warn('A project has no settings to be found, so any picture may be its background', {
        context: LOG_CONTEXT, projectId: id, mountPointId: storeId,
      });
      unread.push(name?.trim() ? `the project "${name}"` : 'a project');
    }
    for (const linkId of idsInText(text)) if (wanted.has(linkId)) shown.add(linkId);
  }
  logger.debug('Projects showing some pictures', {
    context: LOG_CONTEXT, asked: wanted.size, projects: projects.length, shown: shown.size, unread: unread.length,
  });
  return { shown, unread };
}
