/**
 * Group Knowledge — the per-group `Knowledge/` folder inside each group's
 * official document store. (The group's `Scenarios/` folder is addressed
 * through the scenario location, `lib/scenarios/location.ts`.)
 *
 * @module mount-index/group-knowledge
 */

import { logger } from '@/lib/logger';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { ensureFolderPath } from '@/lib/mount-index/folder-paths';

export const GROUP_KNOWLEDGE_FOLDER = 'Knowledge';

/**
 * Idempotent: ensure the `Knowledge/` folder exists in the given mount point.
 * Returns the folder ID, or null when it is missing and the store takes no write
 * right now: the group can still be read.
 */
export async function ensureGroupKnowledgeFolder(
  mountPointId: string,
): Promise<{ folderId: string | null }> {
  try {
    return { folderId: await ensureFolderPath(mountPointId, GROUP_KNOWLEDGE_FOLDER) };
  } catch (error) {
    if (!isStoreShut(error)) throw error;
    logger.debug('No Knowledge folder made: the store takes no write', { context: 'mount-index.group-knowledge', mountPointId });
    return { folderId: null };
  }
}
