/**
 * Wardrobe picture import: point each character-owned wardrobe item at the
 * imported vault link that holds its picture, and, for a bundle made before
 * 4.18, give those links the meta the item's record carried.
 *
 * A picture's bytes travel as a vault blob at
 * `Wardrobe/images/<itemId>/<originalFilename>`. From 4.18 its link's meta
 * travels beside it as a `doc_mount_link_meta` record, which the store phase
 * writes, and the item's `imageFileId` names that link; this step points the
 * item at the link the store phase wrote (`idMaps.storedFiles`). Before 4.18
 * the picture's `files` row travelled as metadata on the item's record
 * (`_imageFiles`, now import-only): once the document-store phase has landed
 * the vault and `reconcileRelationships` has pointed the character at it, this
 * step finds each blob in the imported vault, creates a `files` row for it
 * (keeping the exported id when it is free, minting one when not; rows are
 * still written until refactor 4.17 Phase 8 part 2) and gives its link the
 * row's meta (and its caption, when the link has none), then points the
 * item's `imageFileId` at the link that holds its
 * own copy. The exported `files.id` maps to that link in
 * `idMaps.storedFiles`.
 *
 * The vault-borne item keeps its exported id — the vault's `Wardrobe/*.md`
 * frontmatter carries it — so paths and `linkedTo` use that id. A pre-A2
 * bundle (no vault records) carries no bytes: its items were created by
 * `importCharacters` with no picture and stay that way.
 *
 * Design of record: docs/developer/features/complete/wardrobe-item-images.md §7
 *
 * @module import/quilltap-import/import-wardrobe-images
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { buildMountBlobStorageKey } from '@/lib/file-storage/mount-blob-key';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { wardrobeItemImagePath } from '@/lib/file-storage/wardrobe-image-bridge';
import type { ExportedCharacter } from '@/lib/export/types';
import type { IdMappingState } from './types';

const moduleLogger = logger.child({ module: 'import:wardrobe-images' });

/**
 * Returns the number of picture rows created. Never throws; failures become
 * warnings and the item is left without that picture.
 */
export async function importWardrobeItemImages(
  characters: readonly ExportedCharacter[],
  idMaps: IdMappingState,
  warnings: string[],
): Promise<number> {
  const repos = getRepositories();
  let created = 0;

  for (const character of characters) {
    const newCharacterId = idMaps.characters.get(character.id);
    if (!newCharacterId) continue;

    // A pre-4.18 item carries its pictures as `_imageFiles`; a 4.18 item
    // names its current picture's vault link alone.
    const items = (character.wardrobeItems ?? []).filter(
      (i) => (i._imageFiles?.length ?? 0) > 0 || !!i.imageFileId,
    );
    if (items.length === 0) continue;

    const exportedVaultId = idMaps.characterVaultMounts.get(newCharacterId);
    const mountPointId = exportedVaultId ? idMaps.mountPoints.get(exportedVaultId) : undefined;
    if (!mountPointId) {
      moduleLogger.debug('No imported vault for character; wardrobe pictures not carried', {
        characterId: newCharacterId,
        itemCount: items.length,
      });
      continue;
    }

    for (const item of items) {
      const fileIdMap = new Map<string, string>();
      for (const image of item._imageFiles ?? []) {
        try {
          const relativePath = wardrobeItemImagePath(item.id, image.originalFilename);
          const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
          const blob = link ? await repos.docMountBlobs.findByFileId(link.fileId) : null;
          if (!link || !blob) {
            warnings.push(`Wardrobe item "${item.title}" lost a picture whose bytes were not in the bundle (${image.originalFilename}).`);
            continue;
          }

          const fileId = (await repos.files.findById(image.id)) ? randomUUID() : image.id;
          const rowFields = {
            width: image.width ?? null,
            height: image.height ?? null,
            linkedTo: [item.id],
            source: image.source,
            category: 'IMAGE' as const,
            generationPrompt: image.generationPrompt ?? null,
            generationModel: image.generationModel ?? null,
            generationRevisedPrompt: image.generationRevisedPrompt ?? null,
            tags: [item.id],
          };
          await repos.files.create(
            {
              sha256: link.sha256,
              originalFilename: image.originalFilename,
              mimeType: blob.storedMimeType,
              size: link.fileSizeBytes,
              ...rowFields,
              description: image.description ?? null,
              storageKey: buildMountBlobStorageKey(mountPointId, blob.id),
              projectId: null,
              folderPath: null,
            },
            { id: fileId, createdAt: image.createdAt },
          );
          // The vault link the store import brought holds the picture; the
          // row's meta and subjects go beside it (refactor 4.17 Phase 7).
          const linkMeta = linkMetaFromFileRow(rowFields);
          if (linkMeta) await repos.docMountLinkMeta.upsertLinkMeta(link.id, linkMeta);
          // So does the row's caption, when the link has none of its own
          // (file identity spec §5.9: old `_imageFiles` become the vault
          // links' meta, and a caption lives on the link).
          if (image.description?.trim() && !link.description?.trim()) {
            await repos.docMountBlobs.updateDescription(blob.id, image.description, link.id);
          }
          // The item, and any reference the bundle carries, names the picture
          // by the link that holds it (refactor 4.17 Phase 5).
          fileIdMap.set(image.id, link.id);
          idMaps.storedFiles.set(image.id, link.id);
          created++;
        } catch (error) {
          warnings.push(
            `Failed to import a picture of wardrobe item "${item.title}": ${getErrorMessage(error)}`,
          );
        }
      }

      // Point the item at its own copy of its current picture — or at none,
      // when that picture did not come along. A bundle from 4.17 on names it
      // by the vault link, which the store phase already mapped; a 4.18
      // bundle's item reaches here with no `_imageFiles` at all.
      const exportedCurrent = item.imageFileId ?? null;
      const current = exportedCurrent
        ? fileIdMap.get(exportedCurrent) ?? idMaps.storedFiles.get(exportedCurrent) ?? null
        : null;
      if (current !== exportedCurrent) {
        try {
          await repos.wardrobe.update(item.id, { imageFileId: current }, newCharacterId);
        } catch (error) {
          warnings.push(
            `Failed to repoint the picture of wardrobe item "${item.title}": ${getErrorMessage(error)}`,
          );
        }
      }
    }
  }

  if (created > 0) {
    moduleLogger.info('Imported wardrobe item pictures', { count: created });
  } else {
    moduleLogger.debug('No wardrobe item pictures to import');
  }
  return created;
}

/**
 * Map each wardrobe picture's exported `files.id` to the imported vault link
 * that holds it, in `idMaps.storedFiles`, without writing anything. Run
 * before the steps that remap references (the avatar and disguise timelines,
 * `reconcileRelationships`): an older bundle's avatar, timeline row or
 * attachment may name a wardrobe picture by its `files.id`, and
 * {@link importWardrobeItemImages}, which writes the rows, can only run once
 * the character points at its imported vault. Needs only the document-store
 * phase's maps. An id already mapped is left as it is. Returns how many it
 * mapped; never throws.
 */
export async function mapWardrobePictureLinks(
  characters: readonly ExportedCharacter[],
  idMaps: IdMappingState,
): Promise<number> {
  const repos = getRepositories();
  let mapped = 0;
  for (const character of characters) {
    const newCharacterId = idMaps.characters.get(character.id);
    const exportedVaultId = newCharacterId ? idMaps.characterVaultMounts.get(newCharacterId) : undefined;
    const mountPointId = exportedVaultId ? idMaps.mountPoints.get(exportedVaultId) : undefined;
    if (!mountPointId) continue;
    for (const item of character.wardrobeItems ?? []) {
      for (const image of item._imageFiles ?? []) {
        if (idMaps.storedFiles.has(image.id)) continue;
        try {
          const link = await repos.docMountFileLinks.findByMountPointAndPath(
            mountPointId,
            wardrobeItemImagePath(item.id, image.originalFilename),
          );
          if (!link) continue;
          idMaps.storedFiles.set(image.id, link.id);
          mapped++;
        } catch (error) {
          moduleLogger.debug('Could not map a wardrobe picture ahead of the reference remap', {
            itemId: item.id,
            fileId: image.id,
            error: getErrorMessage(error),
          });
        }
      }
    }
  }
  moduleLogger.debug('Mapped wardrobe pictures to their imported links ahead of the reference remap', { mapped });
  return mapped;
}
