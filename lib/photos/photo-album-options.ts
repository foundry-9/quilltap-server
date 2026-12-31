/**
 * The shape of a "save this picture into…" choice, and the instance-wide list
 * of them.
 *
 * Two surfaces offer the same `SaveImageDialog`: the Salon (whose candidates
 * are the chat's own — see `GET /api/v1/chats/[id]?action=photo-albums`) and
 * the wardrobe picture viewer, which is not inside any conversation and so
 * offers every document store the operator could file a picture in. Both
 * answer with {@link PhotoAlbumOption}, so the dialog renders either list the
 * same way.
 *
 * @module photos/photo-album-options
 */

import { logger } from '@/lib/logger';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { getArchivedCharacterVaultMountPointIds } from '@/lib/mount-index/character-vault';
import type { RepositoryContainer } from '@/lib/database/repositories';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { compareTitles } from '@/lib/utils/title-sort';
import type { PhotoAlbumKind, PhotoAlbumOption } from './photo-album-options.types';

export type { PhotoAlbumKind, PhotoAlbumOption } from './photo-album-options.types';

const KIND_ORDER: Record<PhotoAlbumKind, number> = {
  character: 0,
  project: 1,
  'document-store': 2,
  general: 3,
};

/**
 * The stores whose album the save dialog may offer, by id: every enabled one.
 * One that is switched off refuses the save (`runAlbumSave`), so neither list
 * offers it, nor opens on it. One that is being converted is offered: it takes
 * the picture when the conversion has ended, and until then the save says so.
 */
export async function findAlbumStores(
  repos: Pick<RepositoryContainer, 'docMountPoints'>,
): Promise<Map<string, DocMountPoint>> {
  return new Map((await repos.docMountPoints.findEnabled()).map((mp) => [mp.id, mp]));
}

/**
 * Every enabled document store a picture may be filed in, outside any chat.
 *
 * Archived characters' vaults are left out: a tombstone's vault is still live
 * and writable, and a save into it would be an edit the archive guards exist
 * to prevent. Character vaults are labelled with their character's name;
 * a project's official store is `project` (asked of the raw rows, so a store
 * that is broken keeps its heading); Quilltap General is `general` and
 * is the default. Sorted by kind, then name.
 */
export async function listAllPhotoAlbumOptions(
  repos: Pick<RepositoryContainer, 'docMountPoints' | 'characters' | 'projects'>,
): Promise<PhotoAlbumOption[]> {
  const [stores, archivedVaultIds, generalId, characters, projects] = await Promise.all([
    findAlbumStores(repos),
    getArchivedCharacterVaultMountPointIds(),
    getGeneralMountPointId(),
    repos.characters.findAllRaw(),
    repos.projects.findAllRaw(),
  ]);

  const archived = new Set(archivedVaultIds);
  const characterByVault = new Map<string, { id: string; name: string; controlledBy?: string | null }>();
  for (const c of characters) {
    if (c.characterDocumentMountPointId && !c.archivedAt) {
      characterByVault.set(c.characterDocumentMountPointId, c);
    }
  }
  const projectStoreIds = new Set(
    projects.map((p) => p.officialMountPointId).filter((id): id is string => !!id),
  );

  const options: PhotoAlbumOption[] = [];
  for (const mp of stores.values()) {
    if (archived.has(mp.id)) continue;
    const character = characterByVault.get(mp.id);
    if (character) {
      options.push({
        mountPointId: mp.id,
        name: character.name,
        kind: 'character',
        characterId: character.id,
        isUserCharacter: character.controlledBy === 'user',
      });
    } else if (mp.id === generalId) {
      options.push({ mountPointId: mp.id, name: mp.name, kind: 'general', isDefault: true });
    } else if (projectStoreIds.has(mp.id)) {
      options.push({ mountPointId: mp.id, name: mp.name, kind: 'project' });
    } else {
      // Includes a retired `<Name> Version … Store` no character points at.
      options.push({ mountPointId: mp.id, name: mp.name, kind: 'document-store' });
    }
  }

  options.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || compareTitles(a.name, b.name));
  if (options.length > 0 && !options.some((o) => o.isDefault)) {
    options[0].isDefault = true;
  }

  logger.debug('[photo-album-options] Listed every store as a save target', {
    enabledStores: stores.size,
    archivedVaultsSkipped: archivedVaultIds.length,
    offered: options.length,
  });
  return options;
}
