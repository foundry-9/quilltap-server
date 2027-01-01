/**
 * Projects API v1 - Project CRUD Actions
 *
 * GET /api/v1/projects/[id] - Get project details (default)
 * PUT /api/v1/projects/[id] - Update project (default)
 * DELETE /api/v1/projects/[id] - Delete project (default)
 */

import { deleteWithItsId } from '@/lib/file-storage/deleted-ids';
import { assertHistoryReadable, deleteHistoryOfOwner } from '@/lib/history/manage';
import { exists, enrichWithDefaultImage } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { isInstalledSearchProvider, UNKNOWN_SEARCH_PROVIDER_MESSAGE } from '@/lib/tools/web-search-provider-name';
import type { DeletedFromFilesResponse } from '@/lib/api/contract/responses';
import { updateProjectSchema } from '@/lib/api/contract/schemas/projects';
import type { RequestContext } from '@/lib/api/middleware';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { toError } from '@/lib/error-utils';
import { findProjectFileStats } from '@/lib/projects/project-file-stats';

type Repos = RequestContext['repos'];
type StoredProject = NonNullable<Awaited<ReturnType<Repos['projects']['findById']>>>;

/**
 * The project as the detail page consumes it: the roster expanded from bare
 * ids to display entries, plus chat/file/character counts. Every response the
 * page swaps into its state must carry this shape, or the Characters card
 * reads string ids as entries and shows an empty roster.
 */
async function enrichProject(project: StoredProject, repos: Repos) {
  // Get chats in this project
  const projectChats = await repos.chats.findByProjectId(project.id);

  // Its file count as its Files card counts it (refactor 4.17 Phase 8 part
  // 2): its rows from before 4.18 and the links with meta in its own store.
  const fileCount = (await findProjectFileStats([project.id], repos)).get(project.id)?.count ?? 0;
  logger.debug('[Projects v1] Project file count', { projectId: project.id, fileCount });

  // Get characters in roster with their details
  const enrichedCharacterRoster = await Promise.all(
    project.characterRoster.map(async (charId: string) => {
      // The row is enough: an unreadable vault must not fail the whole list.
      const char = await repos.characters.findByIdRaw(charId);
      if (!char) return null;

      // Count chats with this character in this project
      const charProjectChats = projectChats.filter(chat =>
        chat.participants?.some((p: any) => p.characterId === charId)
      );

      // Get default image for avatar display
      const defaultImage = await enrichWithDefaultImage(char.defaultImageId, repos);

      return {
        id: char.id,
        name: char.name,
        defaultImageId: char.defaultImageId,
        defaultImage,
        tags: char.tags || [],
        chatCount: charProjectChats.length,
      };
    })
  );

  return {
    ...project,
    characterRoster: enrichedCharacterRoster.filter(Boolean),
    _count: {
      chats: projectChats.length,
      files: fileCount,
      characters: project.characterRoster.length,
    },
  };
}

/**
 * Get project details with enriched roster and counts
 */
export async function handleGetDefault(
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const project = await repos.projects.findById(projectId);

    if (!exists(project)) {
      return notFound('Project');
    }

    return successResponse({ project: await enrichProject(project, repos) });
  } catch (error) {
    // The middleware says what could not be read.
    if (isUnreadableError(error)) throw error;
    logger.error('[Projects v1] Error fetching project', { projectId }, toError(error));
    return serverError('Failed to fetch project');
  }
}

/**
 * Update project
 */
export async function handlePutDefault(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const existingProject = await repos.projects.findById(projectId);

  if (!exists(existingProject)) {
    return notFound('Project');
  }

  const body = await req.json();
  const validatedData = updateProjectSchema.parse(body);
  if (validatedData.webSearchProviderName && !isInstalledSearchProvider(validatedData.webSearchProviderName)) {
    return badRequest(UNKNOWN_SEARCH_PROVIDER_MESSAGE);
  }

  const project = await repos.projects.update(projectId, validatedData);
  if (!project) {
    return notFound('Project');
  }

  logger.info('[Projects v1] Project updated', { projectId });

  return successResponse({ project: await enrichProject(project, repos) });
}

/**
 * Delete project and disassociate chats/files
 */
export async function handleDeleteProject(
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const existingProject = await repos.projects.findById(projectId);

    if (!exists(existingProject)) {
      return notFound('Project');
    }

    // A history that cannot be read stops the delete before anything is changed.
    await assertHistoryReadable('project', projectId);

    // Remove projectId from associated chats
    const projectChats = await repos.chats.findByProjectId(projectId);
    for (const chat of projectChats) {
      await repos.chats.update(chat.id, { projectId: null });
    }

    // Files filed for the project by subject (what an older `files` row's
    // `projectId` named; refactor 4.17 Phase 11 moved it onto the link) stop
    // naming it. The files themselves stay where they are. Those of a frozen
    // store name it still, and the removal is owed.
    const { files: subjectsRemoved, owedBy } = await deleteWithItsId('project', projectId, async () => {
      // Its history row, cursors and filings go; the filed documents stay or go with the store.
      await deleteHistoryOfOwner('project', projectId);
      await repos.projects.delete(projectId);
    });

    logger.info('[Projects v1] Project deleted', { projectId, chats: projectChats.length, subjectsRemoved, owedBy: owedBy.length });

    return successResponse<DeletedFromFilesResponse>({ success: true, owedBy });
  } catch (error) {
    logger.error('[Projects v1] Error deleting project', { projectId }, toError(error));
    return serverError('Failed to delete project');
  }
}
