/**
 * Tags API v1 - Collection Endpoint
 *
 * GET /api/v1/tags - List all tags or search tags
 * GET /api/v1/tags?search=query - Search tags by name
 * POST /api/v1/tags - Create a new tag
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { created, successResponse } from '@/lib/api/responses';
import { compareTitles } from '@/lib/utils/title-sort';
import { createTagSchema } from '@/lib/api/contract/schemas/tags';
import { tagNameKey } from '@/lib/tags/name';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req: Request, { repos }) => {
  const searchParams = requestUrl(req).searchParams;
  const search = searchParams.get('search');

  // Get all tags for the user
  let tags = await repos.tags.findAll();

  // Filter by search if provided
  if (search) {
    const searched = tagNameKey(search);
    tags = tags.filter(tag => tagNameKey(tag.name).includes(searched));
  }

  // Sort by name
  tags.sort((a, b) => compareTitles(a.name, b.name));

  // Get usage counts for each tag across all taggable entity types
  // A stored file's tags are its link's meta (refactor 4.17 Phase 8 part 2):
  // the count is the live links carrying the tag.
  const [allCharacters, allChats, allConnections, allImageProfiles, allEmbeddingProfiles, fileTagCounts] = await Promise.all([
    repos.characters.findAll(),
    repos.chats.findAll(),
    repos.connections.findAll(),
    repos.imageProfiles.findAll(),
    repos.embeddingProfiles.findAll(),
    repos.docMountLinkMeta.findTagUsageCounts(),
  ]);
  logger.debug('[Tags v1] Counting tag usage', { tags: tags.length, taggedByFiles: fileTagCounts.size });

  const tagsWithCounts = tags.map(tag => {
    const characterTags = allCharacters.filter(c => c.tags.includes(tag.id)).length;
    const chatTags = allChats.filter(c => c.tags.includes(tag.id)).length;
    const connectionProfileTags = allConnections.filter(c => c.tags.includes(tag.id)).length;
    const imageProfileTags = allImageProfiles.filter(c => c.tags.includes(tag.id)).length;
    const embeddingProfileTags = allEmbeddingProfiles.filter(c => c.tags.includes(tag.id)).length;
    const fileTags = fileTagCounts.get(tag.id) ?? 0;

    return {
      id: tag.id,
      name: tag.name,
      quickHide: tag.quickHide,
      visualStyle: tag.visualStyle ?? null,
      createdAt: tag.createdAt,
      updatedAt: tag.updatedAt,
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
  });

  return successResponse({
    tags: tagsWithCounts,
    count: tagsWithCounts.length,
  });
});

// ============================================================================
// POST Handler
// ============================================================================

export const POST = createContextHandler(async (req: Request, { repos }) => {
  const body = await req.json();
  const validatedData = createTagSchema.parse(body);

  // Check if a tag of this name already exists
  const existingTag = await repos.tags.findByName(validatedData.name);

  if (existingTag) {// Return existing tag instead of creating duplicate
    return successResponse({ tag: existingTag });
  }

  // Create tag
  const tag = await repos.tags.create({
    name: validatedData.name,
    nameLower: tagNameKey(validatedData.name),
    quickHide: false,
  });

  logger.info('[Tags v1] Tag created', {
    tagId: tag.id,
    tagName: tag.name,
  });

  return created({ tag });
});
