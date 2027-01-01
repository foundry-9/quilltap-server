/**
 * Images API v1 - Individual Image Endpoint
 *
 * GET /api/v1/images/[id] - Get a specific image
 * DELETE /api/v1/images/[id] - Delete an image (through `deleteStoredFile`; `dissociate=true` takes it out of what uses it)
 * POST /api/v1/images/[id]?action=add-tag - Add tag to image
 * POST /api/v1/images/[id]?action=remove-tag - Remove tag from image
 */

import { idsOfThingsGone, withoutGone } from '@/lib/file-storage/removals-owed';
import { guardLinkStore } from '@/lib/files/link-store-guard';
import { createContextParamsHandler, exists } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { successResponse, notFound, badRequest, serverError, forbidden, type ApiResponse } from '@/lib/api/responses';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { findStoredFilesByLinkIds, storedFileNameOf, storedMimeTypeOf, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { API } from '@/lib/api/contract';
import { addTagSchema, removeTagSchema } from '@/lib/api/contract/schemas/images';
import { resolveStoredFile, storedFileUrl, type ResolvedStoredFile } from '@/lib/files/stored-file-ref';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { toError } from '@/lib/error-utils';

type CharacterGalleryLink = { characterId: string; characterName: string; linkId: string };

/**
 * Which character vaults hold a copy of these bytes in their photo album,
 * from the photo-link summary.
 */
async function characterGalleryLinksFor(
  sha256: string,
  allCharacters: Array<{ id: string; name: string }>,
  repos: Parameters<typeof getPhotoLinkSummaryBySha256>[1]
): Promise<CharacterGalleryLink[]> {
  const links: CharacterGalleryLink[] = [];
  const mountToCharacter = new Map<string, { id: string; name: string }>();
  for (const c of allCharacters) {
    if ((c as any).characterDocumentMountPointId) {
      mountToCharacter.set((c as any).characterDocumentMountPointId, { id: c.id, name: c.name });
    }
  }
  const summary = await getPhotoLinkSummaryBySha256(sha256, repos);
  for (const linker of summary.linkers) {
    if (linker.mountStoreType === 'character' && linker.isPhotoAlbum) {
      const char = mountToCharacter.get(linker.mountPointId);
      if (char) {
        links.push({ characterId: char.id, characterName: char.name, linkId: linker.linkId });
      }
    }
  }
  return links;
}

/**
 * What an id names here: the stored file it resolves to (`resolveStoredFile`,
 * from text — the id may come from an old URL or a model's quote) with its
 * meta (refactor 4.17 Phase 8 part 2: a picture's record is its link's meta;
 * rows written before then gave their links meta).
 */
async function lookUpImage(
  id: string,
  repos: RepositoryContainer,
): Promise<{ resolved: ResolvedStoredFile | null; record: StoredFileRecord | null }> {
  const resolved = await resolveStoredFile(id, repos, { fromText: true });
  const record = resolved ? (await findStoredFilesByLinkIds([resolved.linkId], repos))[0] ?? null : null;
  logger.debug('[Images v1] Looked up image id', {
    id,
    linkId: resolved?.linkId ?? null,
    via: resolved?.via ?? null,
    hasMeta: !!record?.meta,
  });
  return { resolved, record };
}

/** Whether a stored file is a picture: its meta's category, else its stored type. */
function isPicture(record: StoredFileRecord): boolean {
  return record.meta
    ? record.meta.category === 'IMAGE' || record.meta.category === 'AVATAR'
    : storedMimeTypeOf(record.link).startsWith('image/');
}

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextParamsHandler<{ id: string }>(async (_req, { user, repos }, { id }) => {
  try {
    const { record } = await lookUpImage(id, repos);

    if (!record) {
      // No stored file under this id (a row whose bytes are gone names nothing).
      return notFound('Image');
    }
    const { link, meta } = record;

    if (!meta) {
      // A picture Quilltap wrote no meta for (an album picture kept before
      // 4.18, a file put in a store by hand); the image viewer is handed its
      // link id (#260). Answer with its albums.
      if ((link.originalMimeType ?? '').startsWith('image/')) {
        const allCharacters = await repos.characters.findAll();
        const characterGalleryLinks = await characterGalleryLinksFor(link.sha256, allCharacters, repos);
        logger.debug('[Images v1] Resolved an album link id', { linkId: link.id, albums: characterGalleryLinks.length });
        return successResponse({
          data: {
            id: link.id,
            linkId: link.id,
            userId: user.id,
            filename: link.originalFileName ?? link.fileName,
            mimeType: link.originalMimeType,
            characterGalleryLinks,
          },
        });
      }
      return notFound('Image');
    }

    // Verify file category
    if (meta.category !== 'IMAGE' && meta.category !== 'AVATAR') {
      return notFound('Image');
    }

    // Count usages by checking related entities: every stored reference
    // holds the link id (refactor 4.17 Phase 5).
    const allCharacters = await repos.characters.findAll();

    const charactersUsingAsDefault = allCharacters.filter(c => c.defaultImageId === record.linkId).length;
    const chatAvatarOverrides = allCharacters.reduce((count, c) => {
      return count + c.avatarOverrides.filter(o => o.imageId === record.linkId).length;
    }, 0);

    // Map source to old format
    const source = meta.source === 'UPLOADED' ? 'upload' :
                   meta.source === 'IMPORTED' ? 'import' :
                   meta.source === 'GENERATED' ? 'generated' : 'upload';

    // Determine tag types
    const characterIds = new Set(allCharacters.map(c => c.id));
    const tags = withoutGone(meta.tags, await idsOfThingsGone()).map((tagId: string) => {
      let tagType: 'CHARACTER' | 'CHAT' | 'THEME' = 'THEME';
      if (characterIds.has(tagId)) {
        tagType = 'CHARACTER';
      }
      return { tagId, tagType };
    });

    const characterGalleryLinks = await characterGalleryLinksFor(link.sha256, allCharacters, repos);

    logger.debug('[Images v1] Image read from its link and meta', { linkId: record.linkId, albums: characterGalleryLinks.length });
    // The picture's id is its link's; no `files` row describes a picture
    // stored from 4.18 on, so `fileId` is the link id too.
    return successResponse({
      data: {
        id: record.linkId,
        linkId: record.linkId,
        fileId: record.linkId,
        userId: user.id,
        filename: storedFileNameOf(link),
        filepath: storedFileUrl(record.linkId),
        mimeType: storedMimeTypeOf(link),
        size: link.fileSizeBytes,
        width: meta.width ?? null,
        height: meta.height ?? null,
        source,
        generationPrompt: meta.generationPrompt ?? null,
        generationModel: meta.generationModel ?? null,
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
        tags,
        characterGalleryLinks,
        _count: {
          charactersUsingAsDefault,
          chatAvatarOverrides,
        },
      },
    });
  } catch (error) {
    logger.error('[Images v1] Error fetching image', { imageId: id }, toError(error));
    return serverError('Failed to fetch image');
  }
});

// ============================================================================
// DELETE Handler
// ============================================================================

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
//
// A picture is deleted by its link through `deleteStoredFile` (refactor 4.17
// file identity spec §5.8): an album picture is deleted like any other. One
// in use (a portrait, a per-chat override, an attachment) is refused with
// `FILE_HAS_ASSOCIATIONS` unless `dissociate=true`. An id that names no link
// (refactor 4.17 Phase 11: a retired row id without a live alias) is a 404.
export const DELETE = createContextParamsHandler<{ id: string }>(async (req, { repos }, { id }) => {
  try {
    const { resolved, record } = await lookUpImage(id, repos);
    const dissociate = new URL(req.url).searchParams.get('dissociate') === 'true';

    if (!resolved || !record) {
      logger.debug('[Images v1] No stored picture to delete under this id', { imageId: id });
      return notFound('Image');
    }
    if (!isPicture(record)) {
      logger.debug('[Images v1] Refused to delete a stored file that is not a picture', { imageId: id, linkId: resolved.linkId });
      return notFound('Image');
    }
    const result = await deleteStoredFile(resolved.linkId, { dissociate, watchRemoval: closingOpenDocuments(repos) }, repos);
    if (result.status === 'in-use') return fileInUseResponse(result.associations);
    if (result.status === 'not-found') return notFound('Image');
    logger.info('[Images v1] Image deleted', { imageId: id, linkId: resolved.linkId, via: resolved.via });
    return successResponse({ success: true });
  } catch (error) {
    // A store that refuses the delete (disabled, being converted) is a 409 that says so.
    const refused = storeRefusalResponse(error, 'delete image', { imageId: id });
    if (refused) return refused;
    logger.error('[Images v1] Error deleting image', { imageId: id }, toError(error));
    return serverError('Failed to delete image');
  }
});

// ============================================================================
// POST Handler - Actions
// ============================================================================

export const POST = createContextParamsHandler<{ id: string }>(async (req, { repos }, { id }) => {
  // The stored file, by its link id.
  const record = await findTaggableImage(id, repos);
  if (!record) {
    return notFound('Image');
  }

  return dispatchAction(req, API['/api/v1/images/[id]'].POST, {
    'add-tag': () => handleAddTag(req, repos, record),
    'remove-tag': () => handleRemoveTag(req, repos, record),
  });
});

/** The stored file a tag action names, by its link id; null when none (or it has no meta to tag). */
async function findTaggableImage(id: string, repos: RepositoryContainer): Promise<StoredFileRecord | null> {
  const linkId = (await resolveStoredFile(id, repos))?.linkId ?? null;
  const record = linkId ? (await findStoredFilesByLinkIds([linkId], repos))[0] ?? null : null;
  logger.debug('[Images v1] Tag action names a stored file', { id, linkId, hasMeta: !!record?.meta });
  return record?.meta ? record : null;
}

// ============================================================================
// Helper: Add Tag
// ============================================================================

async function handleAddTag(req: Request, repos: RepositoryContainer, record: StoredFileRecord): Promise<ApiResponse> {
  const body = await req.json();
  const { tagType, tagId } = addTagSchema.parse(body);
  const imageId = record.linkId;

  // Verify file is an image
  if (record.meta?.category !== 'IMAGE') {
    return badRequest('File is not an image');
  }

  // Verify the tagged entity exists and belongs to user
  const entityError = await verifyTaggedEntity(tagType, tagId, repos);
  if (entityError) {
    return entityError;
  }

  // Check if tag already exists
  if (record.meta.tags.includes(tagId)) {
    return successResponse({
      data: {
        imageId,
        tagType,
        tagId,
        alreadyTagged: true,
      },
    });
  }

  // The tag goes on the stored file's meta (refactor 4.17 Phase 8 part 2).
  await guardLinkStore(imageId, 'images.addTag');
  await repos.docMountLinkMeta.addTag(imageId, tagId);

  logger.info('[Images v1] Tag added to image', {
    imageId,
    tagId,
    tagType,
  });

  return successResponse(
    {
      data: {
        imageId,
        tagType,
        tagId,
      },
    },
    201
  );
}

// ============================================================================
// Helper: Remove Tag
// ============================================================================

async function handleRemoveTag(req: Request, repos: RepositoryContainer, record: StoredFileRecord): Promise<ApiResponse> {
  const body = await req.json();
  const { tagId } = removeTagSchema.parse(body);
  const imageId = record.linkId;

  // The tag comes off the stored file's meta (refactor 4.17 Phase 8 part 2).
  await guardLinkStore(imageId, 'images.removeTag', 'delete');
  await repos.docMountLinkMeta.removeTag(imageId, tagId);

  logger.info('[Images v1] Tag removed from image', {
    imageId,
    tagId,
  });

  return successResponse({ success: true });
}

// ============================================================================
// Helper: Verify Tagged Entity
// ============================================================================

async function verifyTaggedEntity(
  tagType: 'CHAT' | 'THEME',
  tagId: string,
  repos: any
): Promise<ApiResponse | null> {
  if (tagType === 'CHAT') {
    const chat = await repos.chats.findById(tagId);
    if (!chat) {
      return notFound('Chat');
    }
  }

  return null;
}
