/**
 * The chats a replace across the whole instance looks at: the operator's own,
 * of the kinds global search lists. Calliope's theme conversations belong to
 * a draft and are reached from the theme editor, never as chats.
 *
 * @module search-replace/global/chats
 */

import { getRepositories } from '@/lib/repositories/factory';
import { isListedInGlobalSearch } from '@/lib/schemas/chat.types';
import type { ChatMetadata } from '@/lib/schemas/types';

/**
 * Strict: a failed read throws (and the engine notes the class as not
 * rewritten) rather than reading as "no chats", which would report 0 changed.
 */
export async function listReplaceableChats(userId: string): Promise<ChatMetadata[]> {
  const chats = await getRepositories().chats.findByUserIdOrThrow(userId);
  return chats.filter((chat) => isListedInGlobalSearch(chat.chatType));
}

/** How a chat is named in a preview row or a failure line. */
export function chatLabel(chat: Pick<ChatMetadata, 'title'>): string {
  const title = typeof chat.title === 'string' ? chat.title.trim() : '';
  return `Chat: ${title.length > 0 ? title : 'Untitled'}`;
}
