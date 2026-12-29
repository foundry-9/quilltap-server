/**
 * Tag Inheritance for Files
 *
 * When files are added to the system (uploaded, imported, or generated),
 * they should inherit tags from the entities they are linked to.
 * This module provides the logic to look up and merge tags from
 * characters, personas, chats, and other taggable entities.
 */

import { getRepositories } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

/**
 * Get inherited tags from linked entities.
 *
 * For each entity ID in linkedEntityIds, looks up the entity
 * (character, chat, connection profile, image profile, embedding profile)
 * and collects all their tags into a merged set.
 *
 * @param linkedEntityIds - Array of entity UUIDs that a file is linked to
 * @returns Array of unique tag UUIDs inherited from all linked entities
 */
export async function getInheritedTags(
  linkedEntityIds: string[]
): Promise<string[]> {
  if (!linkedEntityIds || linkedEntityIds.length === 0) {
    return [];
  }

  const repos = getRepositories();
  const allTags = new Set<string>();
  const checkedEntities: string[] = [];

  for (const entityId of linkedEntityIds) {
    try {
      // Try character
      // The tags are on the row: a character with a broken vault still gives them.
      const character = await repos.characters.findByIdRaw(entityId);
      if (character) {
        character.tags?.forEach(tag => allTags.add(tag));
        checkedEntities.push(`character:${entityId}`);
        continue;
      }

      // Try chat
      const chat = await repos.chats.findById(entityId);
      if (chat) {
        chat.tags?.forEach(tag => allTags.add(tag));
        checkedEntities.push(`chat:${entityId}`);
        continue;
      }

      // Try connection profile
      const connectionProfile = await repos.connections.findById(entityId);
      if (connectionProfile) {
        connectionProfile.tags?.forEach((tag: string) => allTags.add(tag));
        checkedEntities.push(`connectionProfile:${entityId}`);
        continue;
      }

      // Try image profile
      const imageProfile = await repos.imageProfiles.findById(entityId);
      if (imageProfile) {
        imageProfile.tags?.forEach(tag => allTags.add(tag));
        checkedEntities.push(`imageProfile:${entityId}`);
        continue;
      }

      // Try embedding profile
      const embeddingProfile = await repos.embeddingProfiles.findById(entityId);
      if (embeddingProfile) {
        embeddingProfile.tags?.forEach(tag => allTags.add(tag));
        checkedEntities.push(`embeddingProfile:${entityId}`);
        continue;
      }

      // Entity not found in any repository - might be a message ID or other non-taggable entity
    } catch (error) {
      logger.warn('A file goes without the tags of something it is linked to, which could not be read', {
        context: 'files.tag-inheritance', entityId, error: getErrorMessage(error),
      });
    }
  }

  const inheritedTags = Array.from(allTags);
  return inheritedTags;
}

/**
 * Merge existing tags with inherited tags, removing duplicates.
 *
 * @param existingTags - Tags already on the file
 * @param inheritedTags - Tags inherited from linked entities
 * @returns Merged array of unique tag UUIDs
 */
export function mergeTags(existingTags: string[], inheritedTags: string[]): string[] {
  const merged = new Set<string>([...existingTags, ...inheritedTags]);
  return Array.from(merged);
}
