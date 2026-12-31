/**
 * Chats API v1 - Group Stores Action
 *
 * GET /api/v1/chats/[id]?action=group-stores
 *
 * Returns the document stores belonging to the groups that the current
 * chat's user-persona character(s) are members of. Used by the
 * LibraryFilePickerModal to show a "Group Files" section above the
 * Projects section. `unread` names what could not be read, so that `stores`
 * may be missing some.
 */
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { notFound, successResponse, type ApiResponse } from '@/lib/api/responses';
import { castGroupMounts } from '@/lib/mount-index/reach';
import { readForTier } from '@/lib/mount-index/unread-tier';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/api/middleware';

export async function handleGetGroupStores(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return notFound('Chat');
  }

  // The group tier of the cast this picker serves: the user-controlled
  // character participants (the persona's groups), through the shared walk.
  const personaIds = chat.participants
    .filter(
      (p) => p.type === 'CHARACTER' && !!p.characterId && p.controlledBy === 'user' && p.status !== 'removed',
    )
    .map((p) => p.characterId as string);
  const { mountPointIds: mountIds, unread } = await castGroupMounts(personaIds);

  const stores: Array<{
    id: string;
    name: string;
    mountType: string;
    storeType: string;
    enabled: boolean;
  }> = [];

  for (const id of mountIds) {
    const mp = await readForTier(unread, { tier: 'group', ownerId: null }, () => repos.docMountPoints.findById(id));
    if (!mp || !storeMayBeRead(mp)) continue;
    if (mp.mountType !== 'database') continue;
    if (mp.storeType === 'character') continue;

    stores.push({
      id: mp.id,
      name: mp.name,
      mountType: mp.mountType,
      storeType: mp.storeType ?? 'documents',
      enabled: mp.enabled,
    });
  }

  logger.debug('[Chats v1] Resolved persona group stores', {
    chatId,
    personaCount: personaIds.length,
    mountCount: mountIds.length,
    storeCount: stores.length,
    unread: unread.length,
  });
  return successResponse({ stores, unread });
}
