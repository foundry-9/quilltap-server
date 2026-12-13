/**
 * Tags API v1 - Individual Tag Endpoint
 *
 * GET /api/v1/tags/[id] - Get tag details
 * PUT /api/v1/tags/[id] - Update tag
 * DELETE /api/v1/tags/[id] - Delete tag
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, exists } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { notFound, successResponse, badRequest } from '@/lib/api/responses';
import { updateTagSchema } from '@/lib/api/contract/schemas/tags';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextParamsHandler<{ id: string }>(async (req, { repos }, { id }) => {
  const tag = await repos.tags.findById(id);

  if (!exists(tag)) {
    return notFound('Tag');
  }

  // Get usage counts across all taggable entity types
  // A stored file's tags are its link's meta (refactor 4.17 Phase 8 part 2).
  const [allCharacters, allChats, allConnections, allImageProfiles, allEmbeddingProfiles, taggedFiles] = await Promise.all([
    repos.characters.findAll(),
    repos.chats.findAll(),
    repos.connections.findAll(),
    repos.imageProfiles.findAll(),
    repos.embeddingProfiles.findAll(),
    repos.docMountLinkMeta.findByTag(tag.id),
  ]);

  const characterTags = allCharacters.filter(c => c.tags.includes(tag.id)).length;
  const chatTags = allChats.filter(c => c.tags.includes(tag.id)).length;
  const connectionProfileTags = allConnections.filter(c => c.tags.includes(tag.id)).length;
  const imageProfileTags = allImageProfiles.filter(c => c.tags.includes(tag.id)).length;
  const embeddingProfileTags = allEmbeddingProfiles.filter(c => c.tags.includes(tag.id)).length;
  const fileTags = taggedFiles.length;
  logger.debug('[Tags v1] Counted tag usage', { tagId: tag.id, fileTags });

  const enrichedTag = {
    ...tag,
    _count: {
      characterTags,
      chatTags,
      connectionProfileTags,
      imageProfileTags,
      embeddingProfileTags,
      fileTags,
    },
    totalUsage: characterTags + chatTags + connectionProfileTags + imageProfileTags + embeddingProfileTags + fileTags,
  };


  return successResponse({ tag: enrichedTag });
});

// ============================================================================
// PUT Handler
// ============================================================================

export const PUT = createContextParamsHandler<{ id: string }>(async (req, { repos }, { id }) => {
  const existingTag = await repos.tags.findById(id);

  if (!exists(existingTag)) {
    return notFound('Tag');
  }

  const body = await req.json();
  const validatedData = updateTagSchema.parse(body);

  // If name is being changed, ensure it doesn't conflict
  if (validatedData.name && validatedData.name !== existingTag.name) {
    const existingByName = await repos.tags.findByName(validatedData.name);
    if (existingByName && existingByName.id !== id) {
      return badRequest('A tag with this name already exists');
    }
  }

  // Update - the repository will automatically handle nameLower if name is provided
  const tag = await repos.tags.update(id, validatedData);

  logger.info('[Tags v1] Tag updated', { tagId: id });

  return successResponse({ tag });
});

// ============================================================================
// DELETE Handler
// ============================================================================

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(async (req, { repos }, { id }) => {
  const existingTag = await repos.tags.findById(id);

  if (!exists(existingTag)) {
    return notFound('Tag');
  }

  // Remove this tag from all entities that reference it
  const allCharacters = await repos.characters.findAll();
  for (const character of allCharacters) {
    if (character.tags.includes(id)) {
      const updatedTags = character.tags.filter((t: string) => t !== id);
      await repos.characters.update(character.id, { tags: updatedTags });
    }
  }

  const allChats = await repos.chats.findAll();
  for (const chat of allChats) {
    if (chat.tags.includes(id)) {
      const updatedTags = chat.tags.filter((t: string) => t !== id);
      await repos.chats.update(chat.id, { tags: updatedTags });
    }
  }

  const allConnections = await repos.connections.findAll();
  for (const connection of allConnections) {
    if (connection.tags.includes(id)) {
      const updatedTags = connection.tags.filter((t: string) => t !== id);
      await repos.connections.update(connection.id, { tags: updatedTags });
    }
  }

  const allImageProfiles = await repos.imageProfiles.findAll();
  for (const profile of allImageProfiles) {
    if (profile.tags.includes(id)) {
      const updatedTags = profile.tags.filter((t: string) => t !== id);
      await repos.imageProfiles.update(profile.id, { tags: updatedTags });
    }
  }

  const allEmbeddingProfiles = await repos.embeddingProfiles.findAll();
  for (const profile of allEmbeddingProfiles) {
    if (profile.tags.includes(id)) {
      const updatedTags = profile.tags.filter((t: string) => t !== id);
      await repos.embeddingProfiles.update(profile.id, { tags: updatedTags });
    }
  }

  // Off every stored file's link meta (refactor 4.17 Phase 8 part 2: a
  // file's tags are its link's meta; rows are no longer read for tags).
  const taggedFiles = await repos.docMountLinkMeta.findByTag(id);
  for (const meta of taggedFiles) {
    await repos.docMountLinkMeta.removeTag(meta.linkId, id);
  }
  logger.debug('[Tags v1] Removed a deleted tag from stored files', { tagId: id, files: taggedFiles.length });

  // Delete the tag
  await repos.tags.delete(id);

  logger.info('[Tags v1] Tag deleted', { tagId: id });

  return successResponse({ success: true });
});
