/**
 * Images API v1 - Individual Image Endpoint
 *
 * GET /api/v1/images/[id] - Get a specific image
 * DELETE /api/v1/images/[id] - Delete an image
 * POST /api/v1/images/[id]?action=add-tag - Add tag to image
 * POST /api/v1/images/[id]?action=remove-tag - Remove tag from image
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, exists } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { getFilePath } from '@/lib/api/middleware/file-path';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { logger } from '@/lib/logger';
import { successResponse, notFound, badRequest, serverError, forbidden, errorResponse } from '@/lib/api/responses';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { API } from '@/lib/api/contract';
import { addTagSchema, removeTagSchema } from '@/lib/api/contract/schemas/images';
import { findFileRowForId, resolveStoredFile, storedFileUrl, type ResolvedStoredFile } from '@/lib/files/stored-file-ref';
import { editTagForFileRow } from '@/lib/files/row-link-meta';
import type { FileEntry } from '@/lib/schemas/types';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage, toError } from '@/lib/error-utils';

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
 * from text — the id may come from an old URL or a model's quote) and the
 * `files` row that describes it, when one does (`findFileRowForId`: by its
 * own id, the link it records, or the link its alias names), so the link id
 * the image list hands out reaches the row's metadata, usage counts and
 * delete, whether or not the row records its link.
 */
async function lookUpImage(
  id: string,
  repos: Parameters<typeof resolveStoredFile>[1] & Pick<RepositoryContainer, 'files'>,
): Promise<{ resolved: ResolvedStoredFile | null; image: FileEntry | null }> {
  const [resolved, image] = await Promise.all([
    resolveStoredFile(id, repos, { fromText: true }),
    // By its id, the link it records, or (a row written before 4.17) the
    // link its alias names.
    findFileRowForId(id, repos),
  ]);
  logger.debug('[Images v1] Looked up image id', {
    id,
    linkId: resolved?.linkId ?? null,
    via: resolved?.via ?? null,
    fileId: image?.id ?? null,
  });
  return { resolved, image };
}

/** Every id a reference to this picture may hold: the row's, its recorded link, the link it resolved to. */
function referenceIdsOf(image: FileEntry, resolved: ResolvedStoredFile | null): string[] {
  return Array.from(new Set([image.id, image.mountLinkId, resolved?.linkId].filter((v): v is string => !!v)));
}

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextParamsHandler<{ id: string }>(async (_req, { user, repos }, { id }) => {
  try {
    const { resolved, image } = await lookUpImage(id, repos);

    if (!image) {
      // An album picture is a doc_mount_file_links row with no FileEntry; the
      // image viewer is handed its link id (#260). Answer with its albums.
      const link = resolved?.link ?? null;
      if (link && (link.originalMimeType ?? '').startsWith('image/')) {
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
    if (image.category !== 'IMAGE' && image.category !== 'AVATAR') {
      return notFound('Image');
    }

    // Count usages by checking related entities, under every id a reference
    // to this picture may hold.
    const refIds = referenceIdsOf(image, resolved);
    const allCharacters = await repos.characters.findAll();

    const charactersUsingAsDefault = allCharacters.filter(c => !!c.defaultImageId && refIds.includes(c.defaultImageId)).length;
    const chatAvatarOverrides = allCharacters.reduce((count, c) => {
      return count + c.avatarOverrides.filter(o => refIds.includes(o.imageId)).length;
    }, 0);

    // Map source to old format
    const source = image.source === 'UPLOADED' ? 'upload' :
                   image.source === 'IMPORTED' ? 'import' :
                   image.source === 'GENERATED' ? 'generated' : 'upload';

    // Determine tag types
    const characterIds = new Set(allCharacters.map(c => c.id));
    const tags = image.tags.map((tagId: string) => {
      let tagType: 'CHARACTER' | 'CHAT' | 'THEME' = 'THEME';
      if (characterIds.has(tagId)) {
        tagType = 'CHARACTER';
      }
      return { tagId, tagType };
    });

    const characterGalleryLinks = image.sha256
      ? await characterGalleryLinksFor(image.sha256, allCharacters, repos)
      : [];

    // The picture's id is its link's from 4.17; `fileId` is the row's.
    return successResponse({
      data: {
        id: resolved?.linkId ?? image.id,
        linkId: resolved?.linkId ?? null,
        fileId: image.id,
        userId: user.id,
        filename: image.originalFilename,
        filepath: resolved ? storedFileUrl(resolved.linkId) : getFilePath(image),
        mimeType: image.mimeType,
        size: image.size,
        width: image.width,
        height: image.height,
        source,
        generationPrompt: image.generationPrompt,
        generationModel: image.generationModel,
        createdAt: image.createdAt,
        updatedAt: image.updatedAt,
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
export const DELETE = createContextParamsHandler<{ id: string }>(async (_req, { repos }, { id }) => {
  try {
    // Check if image exists
    const { resolved, image } = await lookUpImage(id, repos);

    if (!image) {
      // An album picture is a doc_mount_file_links row with no FileEntry.
      // This route deletes `files` rows only, so it refuses and names the
      // album routes that remove the picture, rather than answering 200 and
      // deleting nothing (#597).
      const link = resolved?.link ?? null;
      if (link && (link.originalMimeType ?? '').startsWith('image/')) {
        const allCharacters = await repos.characters.findAll();
        const characterGalleryLinks = await characterGalleryLinksFor(link.sha256, allCharacters, repos);
        logger.debug('[Images v1] Refused to delete an album link id', { linkId: link.id, albums: characterGalleryLinks.length });
        return errorResponse(
          'This picture lives in a character\'s photo album. Remove it with DELETE /api/v1/characters/[id]/photos/[linkId].',
          409,
          { code: 'ALBUM_PICTURE', details: { linkId: link.id, characterGalleryLinks } },
        );
      }
      return notFound('Image');
    }

    // Verify file category
    if (image.category !== 'IMAGE' && image.category !== 'AVATAR') {
      return notFound('Image');
    }

    // Check if the underlying file actually exists in storage (to detect orphaned metadata)
    let fileExists = false;
    if (image.storageKey) {
      try {
        fileExists = await fileStorageManager.fileExists(image);
      } catch {
        // Storage file does not exist (orphaned)
      }
    }

    // Count usages by checking related entities, under every id a reference
    // to this picture may hold.
    const refIds = referenceIdsOf(image, resolved);
    const allCharacters = await repos.characters.findAll();

    const charactersUsingAsDefault = allCharacters.filter(c => !!c.defaultImageId && refIds.includes(c.defaultImageId));
    const chatAvatarOverrides = allCharacters.reduce((acc, c) => {
      const overrides = c.avatarOverrides.filter(o => refIds.includes(o.imageId));
      return overrides.length > 0 ? [...acc, { characterId: c.id, overrides }] : acc;
    }, [] as Array<{ characterId: string; overrides: Array<{ chatId: string; imageId: string }> }>);

    // Check if image is being used
    const isInUse =
      charactersUsingAsDefault.length > 0 ||
      chatAvatarOverrides.length > 0;

    // If the file is orphaned (doesn't exist), clean up references and allow deletion
    if (!fileExists && isInUse) {
      logger.info('[Images v1] Cleaning up references to orphaned image', {
        imageId: id,
        charactersUsingAsDefault: charactersUsingAsDefault.length,
        chatAvatarOverrides: chatAvatarOverrides.length,
      });

      // Clear defaultImageId on characters
      for (const character of charactersUsingAsDefault) {
        await repos.characters.update(character.id, { defaultImageId: null });
      }

      // Clear avatar overrides
      for (const { characterId, overrides } of chatAvatarOverrides) {
        const character = allCharacters.find(c => c.id === characterId);
        if (character) {
          const updatedOverrides = character.avatarOverrides.filter(o => !refIds.includes(o.imageId));
          await repos.characters.update(characterId, { avatarOverrides: updatedOverrides });
        }
      }
    } else if (isInUse) {
      // File exists and is in use - don't allow deletion
      return badRequest('Image is in use', {
        message: 'This image is currently being used as an avatar or in chat overrides. Please remove all usages before deleting.',
        code: 'IMAGE_IN_USE',
        associations: {
          charactersUsingAsDefault: charactersUsingAsDefault.length,
          chatAvatarOverrides: chatAvatarOverrides.length,
        },
      });
    }

    // Delete from storage if file has storageKey
    if (image.storageKey) {
      try {
        await fileStorageManager.deleteFile(image);
      } catch (storageError) {
        logger.warn('[Images v1] Failed to delete from storage', {
          imageId: id,
          storageKey: image.storageKey,
          error: getErrorMessage(storageError),
        });
        // Continue with metadata deletion even if storage deletion fails
      }
    }

    // Delete file metadata from repository
    const deleted = await repos.files.delete(image.id);

    if (!deleted) {
      logger.warn('[Images v1] Failed to delete file metadata', { imageId: id });
      return serverError('Failed to delete image');
    }

    logger.info('[Images v1] Image deleted successfully', {
      imageId: id,
      filename: image.originalFilename,
    });

    return successResponse({ success: true });
  } catch (error) {
    logger.error('[Images v1] Error deleting image', { imageId: id }, toError(error));
    return serverError('Failed to delete image');
  }
});

// ============================================================================
// POST Handler - Actions
// ============================================================================

export const POST = createContextParamsHandler<{ id: string }>(async (req, { repos }, { id }) => {
  // The row that describes the picture: by its own id, the link it records,
  // or the link its alias names.
  const image = await findFileRowForId(id, repos);
  if (!image) {
    return notFound('Image');
  }

  return dispatchAction(req, API['/api/v1/images/[id]'].POST, {
    'add-tag': () => handleAddTag(req, repos, image.id, image),
    'remove-tag': () => handleRemoveTag(req, repos, image.id, image),
  });
});

// ============================================================================
// Helper: Add Tag
// ============================================================================

async function handleAddTag(req: NextRequest, repos: any, imageId: string, image: any): Promise<NextResponse> {
  const body = await req.json();
  const { tagType, tagId } = addTagSchema.parse(body);

  // Verify file is an image
  if (image.category !== 'IMAGE') {
    return badRequest('File is not an image');
  }

  // Verify the tagged entity exists and belongs to user
  const entityError = await verifyTaggedEntity(tagType, tagId, repos);
  if (entityError) {
    return entityError;
  }

  // Check if tag already exists
  const alreadyTagged = image.tags && image.tags.includes(tagId);

  if (alreadyTagged) {
    return successResponse({
      data: {
        imageId,
        tagType,
        tagId,
        alreadyTagged: true,
      },
    });
  }

  // Add tag to file using repository, and to its link's meta (refactor 4.17 Phase 7)
  await repos.files.addTag(imageId, tagId);
  await editTagForFileRow(image, tagId, 'add', repos);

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

async function handleRemoveTag(req: NextRequest, repos: any, imageId: string, image: any): Promise<NextResponse> {
  const body = await req.json();
  const { tagId } = removeTagSchema.parse(body);

  // Remove the tag using repository, and from its link's meta (refactor 4.17 Phase 7)
  await repos.files.removeTag(imageId, tagId);
  await editTagForFileRow(image, tagId, 'remove', repos);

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
): Promise<NextResponse | null> {
  if (tagType === 'CHAT') {
    const chat = await repos.chats.findById(tagId);
    if (!chat) {
      return notFound('Chat');
    }
  }

  return null;
}
