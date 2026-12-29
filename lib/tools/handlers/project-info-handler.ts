/**
 * Project Info Tool Handler
 *
 * Executes project info tool calls during chat.
 * Provides access to project overview and instructions.
 *
 * @module tools/handlers/project-info-handler
 */

import { logger } from '@/lib/logger'
import { readEach } from '@/lib/database/repositories/read-each'
import { getRepositories } from '@/lib/repositories/factory'
import { pickPrimaryProjectStore } from '@/lib/mount-index/project-store-naming'
import { rowsOpenToCharacter } from './doc-edit/shared'
import {
  ProjectInfoToolOutput,
  ProjectInfoResult,
  ProjectInstructionsResult,
  ProjectCharacterInfo,
  ProjectDocumentStoreInfo,
  validateProjectInfoInput,
} from '../project-info-tool'
import { getErrorMessage, toError } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'

/**
 * Context required for project info execution
 */
export interface ProjectInfoToolContext {
  /** User ID for authentication */
  userId: string
  /** Project ID to query */
  projectId: string
  /** Optional embedding profile ID (kept for future use) */
  embeddingProfileId?: string
}

/**
 * Error thrown during project info execution
 */
export class ProjectInfoError extends Error {
  constructor(
    message: string,
    public code: 'VALIDATION_ERROR' | 'NOT_FOUND' | 'ACCESS_DENIED' | 'EXECUTION_ERROR'
  ) {
    super(message)
    this.name = 'ProjectInfoError'
  }
}

/**
 * Execute get_info action
 */
async function executeGetInfo(
  context: ProjectInfoToolContext
): Promise<ProjectInfoResult | null> {
  const repos = getRepositories()

  // Get project
  const project = await repos.projects.findById(context.projectId)
  if (!project) {
    return null
  }

  // The roster by name. A name is a column, so a character whose vault cannot
  // be read is on the list like the others.
  const names = await repos.characters.findNamesByIds(project.characterRoster)
  const characterRoster: ProjectCharacterInfo[] = project.characterRoster.flatMap((id) => {
    const name = names.get(id)
    return name ? [{ id, name }] : []
  })

  // Count associated items in SQL (each table indexes projectId). The files are
  // counted in the project's store, below, where those closed to characters are
  // left out; `findProjectFileStats` counts every one, for the person's pages.
  const [chatCount, memoryCount] = await Promise.all([
    repos.chats.count({ projectId: context.projectId }),
    repos.memories.count({ projectId: context.projectId }),
  ])
  logger.debug('Project info counts', { projectId: context.projectId, chatCount, memoryCount })

  let documentStore: ProjectDocumentStoreInfo | null = null
  let documentStoreUnread: true | undefined
  try {
    documentStore = await resolveProjectDocumentStore(context, project.officialMountPointId)
  } catch (error) {
    documentStoreUnread = true
    logger.warn('Project info: the project\'s document store could not be read; the answer says so', {
      projectId: context.projectId, error: getErrorMessage(error),
    })
  }

  return {
    id: project.id,
    name: project.name,
    description: project.description,
    allowAnyCharacter: project.allowAnyCharacter,
    characterRoster,
    chatCount,
    memoryCount,
    documentStore,
    ...(documentStoreUnread ? { documentStoreUnread } : {}),
  }
}

/**
 * Resolve the project's own Scriptorium store: the one the
 * project names (`officialMountPointId`) among its links, whatever it is
 * called. Returns null if the project has no link. Its files
 * and blobs are counted as a listing shows them to a character: without those
 * that are closed to characters.
 *
 * @throws when the store cannot be read; the rest of the project info stays usable
 */
async function resolveProjectDocumentStore(
  context: ProjectInfoToolContext,
  officialMountPointId: string | null | undefined,
): Promise<ProjectDocumentStoreInfo | null> {
  const repos = getRepositories()
  const links = await repos.projectDocMountLinks.findByProjectId(context.projectId)
  if (!links.length) return null

  const { rows, unread } = await readEach(links.map((link) => link.mountPointId), (id) => repos.docMountPoints.findById(id))
  const mountPoints = [...rows.values()]

  // The store the project names is reported whatever backs it (a folder as
  // well as the database); only a project that names none is picked for.
  const chosen = officialMountPointId
    ? mountPoints.find((mp) => mp.id === officialMountPointId) ?? null
    : pickPrimaryProjectStore(mountPoints, null)
  if (!chosen) {
    // It may be the one that could not be read: a linked store that is damaged costs only itself.
    const missed = officialMountPointId ? unread.find(({ key }) => key === officialMountPointId) : unread[0]
    if (missed) throw missed.error
    return null
  }

  const [files, blobs] = await Promise.all([
    repos.docMountFiles.findByMountPointId(chosen.id),
    repos.docMountBlobs.listByMountPoint(chosen.id),
  ])
  const caller = { chatId: '', userId: context.userId, projectId: context.projectId }
  const openFiles = await rowsOpenToCharacter(chosen.id, files, caller, { onlyCounted: true })
  // Every blob is one of the files, which are asked on disk only once.
  const openPaths = new Set(openFiles.map((file) => file.relativePath))
  const openBlobs = blobs.filter((blob) => openPaths.has(blob.relativePath))
  return {
    mountPointId: chosen.id,
    name: chosen.name,
    storeType: chosen.storeType,
    fileCount: openFiles.length,
    blobCount: openBlobs.length,
  }
}

/**
 * Execute get_instructions action
 */
async function executeGetInstructions(
  context: ProjectInfoToolContext
): Promise<ProjectInstructionsResult | null> {
  const repos = getRepositories()

  const project = await repos.projects.findById(context.projectId)
  if (!project) {
    return null
  }

  return {
    instructions: project.instructions || null,
    hasInstructions: !!project.instructions,
  }
}

/**
 * Execute a project info tool call
 *
 * @param input - The tool input parameters
 * @param context - Execution context including user and project IDs
 * @returns Tool output with results
 */
export async function executeProjectInfoTool(
  input: unknown,
  context: ProjectInfoToolContext
): Promise<ProjectInfoToolOutput> {
  const log = logger.child({
    module: 'project-info-handler',
    projectId: context.projectId,
    userId: context.userId,
  })

  try {
    // Validate input
    const parsed = validateProjectInfoInput(input)
    if (!parsed) {

      return {
        success: false,
        action: 'get_info',
        error: 'Invalid input: action is required and must be a valid action type',
      }
    }

    const { action } = parsed

    switch (action) {
      case 'get_info': {
        const result = await executeGetInfo(context)
        if (!result) {
          return {
            success: false,
            action,
            error: 'Project not found',
          }
        }
        return {
          success: true,
          action,
          data: result,
        }
      }

      case 'get_instructions': {
        const result = await executeGetInstructions(context)
        if (!result) {
          return {
            success: false,
            action,
            error: 'Project not found',
          }
        }
        return {
          success: true,
          action,
          data: result,
        }
      }

      default:
        return {
          success: false,
          action: action as any,
          error: `Unknown action: ${action}`,
        }
    }
  } catch (error) {
    log.error('Project info tool execution error', {}, toError(error))

    const action = typeof input === 'object' && input !== null && 'action' in input
      ? String((input as Record<string, unknown>).action) as any
      : 'get_info'

    return {
      success: false,
      action,
      error: publicErrorMessage(error, 'Unknown error during project info lookup'),
    }
  }
}

/**
 * Format project info results for inclusion in conversation context
 *
 * @param output - Tool output to format
 * @returns Formatted string suitable for LLM context
 */
export function formatProjectInfoResults(output: ProjectInfoToolOutput): string {
  if (!output.success) {
    return `Project Info Error: ${output.error || 'Unknown error'}`
  }

  switch (output.action) {
    case 'get_info': {
      const info = output.data as ProjectInfoResult
      const parts = [
        `Project: ${info.name}`,
        info.description ? `Description: ${info.description}` : null,
        `Chats: ${info.chatCount}, Memories: ${info.memoryCount}`,
        info.allowAnyCharacter
          ? 'Project files and wardrobe: open to every character'
          : info.characterRoster.length > 0
            ? `Project files and wardrobe: roster only (${info.characterRoster.map(c => c.name).join(', ')})`
            : 'Project files and wardrobe: roster only (roster is empty)',
        info.documentStore
          ? `Document Store: ${info.documentStore.name} (${info.documentStore.fileCount} files, ${info.documentStore.blobCount} blobs, storeType=${info.documentStore.storeType})`
          : info.documentStoreUnread ? 'Document Store: (could not be read)' : 'Document Store: (none linked)',
      ].filter(Boolean)
      return parts.join('\n')
    }

    case 'get_instructions': {
      const inst = output.data as ProjectInstructionsResult
      if (!inst.hasInstructions) {
        return 'No project instructions defined.'
      }
      return `Project Instructions:\n${inst.instructions}`
    }

    default:
      return 'Unknown action result'
  }
}
