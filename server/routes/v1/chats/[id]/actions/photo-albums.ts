/**
 * Chats API v1 - Photo Albums Action
 *
 * GET /api/v1/chats/[id]?action=photo-albums
 *
 * Returns the photo albums of a chat, which the Salon's Save-Image dialog saves to
 * and its file picker looks into:
 *
 *   - one entry per chat participant with a character vault, but for an archived
 *     character, whose vault takes no picture (as `listAllPhotoAlbumOptions` has it)
 *   - the project's own mount point (`officialMountPointId`) if any
 *   - every document store linked to the project
 *   - the instance-wide "Quilltap General" mount point
 *
 * The album of a frozen store is `frozen: true`: it can be looked into and takes
 * no picture. The dialog leaves it out.
 *
 * One option that takes pictures is flagged `isDefault: true`. Preference order:
 *   1. The active impersonated user character (if any)
 *   2. The first user-controlled participant with a vault
 *   3. The Quilltap General album (fallback for all-LLM chats)
 */
import { logger } from '@/lib/logger';
import { notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import { getCharacterVaultStore } from '@/lib/file-storage/character-vault-bridge';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import type { RequestContext } from '@/lib/api/middleware';
import { findAlbumStores, frozenMark, takesPictures, type PhotoAlbumOption } from '@/lib/photos/photo-album-options';
import { toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

export type { PhotoAlbumKind, PhotoAlbumOption } from '@/lib/photos/photo-album-options';

export async function handleGetPhotoAlbums(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }

    const options: PhotoAlbumOption[] = [];
    const seenMountIds = new Set<string>();
    const stores = await findAlbumStores(repos);

    // 1. Participant character vaults.
    for (const participant of chat.participants) {
      if (participant.type !== 'CHARACTER' || !participant.characterId) continue;
      if (participant.status === 'removed') continue;
      const { characterId } = participant;
      const vault = await readOr(null, () => getCharacterVaultStore(characterId), 'the album of one participant is left out');
      if (!vault || !stores.has(vault.mountPointId)) continue;
      if (seenMountIds.has(vault.mountPointId)) continue;

      const character = await readOr(null, () => repos.characters.findByIdRaw(characterId), 'the album is listed under the name of its store');
      if (character?.archivedAt) {
        logger.debug('[Chats v1] The album of an archived participant is not offered', { chatId, characterId });
        continue;
      }
      const displayName = character?.name ?? vault.mountPointName;
      options.push({
        mountPointId: vault.mountPointId,
        name: displayName,
        kind: 'character',
        characterId: participant.characterId,
        participantId: participant.id,
        isUserCharacter: participant.controlledBy === 'user',
        ...frozenMark(stores.get(vault.mountPointId)),
      });
      seenMountIds.add(vault.mountPointId);
    }

    // 2. Project album (officialMountPointId).
    let project = null;
    const { projectId } = chat;
    if (projectId) {
      // The row has the pointer; a store with a damaged file is still a place to save to.
      project = await readOr(null, () => repos.projects.findByIdRaw(projectId), 'the album of the project is listed as an ordinary linked store');
      if (project?.officialMountPointId && !seenMountIds.has(project.officialMountPointId)) {
        const mp = stores.get(project.officialMountPointId);
        if (mp) {
          options.push({
            mountPointId: mp.id,
            name: mp.name,
            kind: 'project',
            ...frozenMark(mp),
          });
          seenMountIds.add(mp.id);
        }
      }
    }

    // 3. Linked document stores for the project.
    if (chat.projectId) {
      const links = await repos.projectDocMountLinks.findByProjectId(chat.projectId);
      for (const link of links) {
        if (seenMountIds.has(link.mountPointId)) continue;
        const mp = stores.get(link.mountPointId);
        if (!mp) continue;
        options.push({
          mountPointId: mp.id,
          name: mp.name,
          kind: 'document-store',
          ...frozenMark(mp),
        });
        seenMountIds.add(mp.id);
      }
    }

    // 4. Quilltap General.
    const generalId = await getGeneralMountPointId();
    if (generalId && !seenMountIds.has(generalId)) {
      const mp = stores.get(generalId);
      if (mp) {
        options.push({
          mountPointId: mp.id,
          name: mp.name,
          kind: 'general',
          ...frozenMark(mp),
        });
        seenMountIds.add(mp.id);
      }
    }

    // 5. Default selection.
    const open = options.filter(takesPictures);
    const activeTypingId = chat.activeTypingParticipantId ?? null;
    const activeImpersonated = activeTypingId
      ? open.find(o => o.kind === 'character' && o.participantId === activeTypingId && o.isUserCharacter)
      : undefined;
    const firstUserCharacter = open.find(o => o.kind === 'character' && o.isUserCharacter);
    const generalOption = open.find(o => o.kind === 'general');
    const defaultOption = activeImpersonated ?? firstUserCharacter ?? generalOption ?? open[0];
    if (defaultOption) {
      defaultOption.isDefault = true;
    }

    logger.debug('[Chats v1] Resolved photo albums', { chatId, readableStores: stores.size, total: options.length });
    return Response.json({ albums: options });
  } catch (error) {
    logger.error('[Chats v1] Failed to resolve photo albums', { chatId }, toError(error));
    return serverError('Failed to resolve photo albums');
  }
}
