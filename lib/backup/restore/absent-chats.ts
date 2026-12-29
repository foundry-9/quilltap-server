/**
 * The rows of a backup that belong to a chat which is not here.
 *
 * A chat can be refused, or be deleted while a restore is putting in its lines
 * or those of a later chat.
 * Its open documents, annotations, informs, chunks and timelines are restored
 * many steps later. Written then, each would be refused by its foreign key with
 * a warning of its own, or, where there is no key (`chat_documents`), be stored
 * for a chat that is not here.
 *
 * @module backup/restore/absent-chats
 */

import type { BackupData } from '@/lib/backup/types';
import type { IdEntity } from '@/lib/backup/id-fields';
import { logger } from '@/lib/logger';

const moduleLogger = logger.child({ module: 'backup:absent-chats' });

/**
 * The kinds of row that belong to one chat, and where a backup carries them.
 * Exactly the entities `ID_FIELDS` drops when their `chatId` names no chat
 * (`absent-chats.test.ts` holds the two equal).
 */
export const ROWS_OF_A_CHAT = {
  chatDocument: 'chatDocuments',
  chatInform: 'chatInforms',
  historySweepCursor: 'historySweepCursors',
  chatSceneClose: 'chatSceneCloses',
  conversationAnnotation: 'conversationAnnotations',
  conversationChunk: 'conversationChunks',
  wardrobeHistory: 'wardrobeHistory',
  avatarTimeline: 'avatarTimeline',
  disguiseTimeline: 'disguiseTimeline',
} as const satisfies Partial<Record<IdEntity, keyof BackupData>>;

/**
 * `data` without the rows of the backup's chats that are not in this instance.
 * Asked once the chats are in. When that cannot be read, every row is kept:
 * "could not look" is not "not here".
 */
export async function withoutRowsOfAbsentChats(
  data: BackupData,
  chats: { findExistingIds(ids: readonly string[]): Promise<Set<string> | null> },
): Promise<BackupData> {
  const ids = data.chats.map((chat) => chat.id);
  const here = await chats.findExistingIds(ids);
  if (!here) return data;
  const absent = new Set(ids.filter((id) => !here.has(id)));
  if (absent.size === 0) return data;

  const kept: BackupData = { ...data };
  const dropped: Record<string, number> = {};
  const keep = <K extends (typeof ROWS_OF_A_CHAT)[keyof typeof ROWS_OF_A_CHAT]>(key: K): void => {
    const rows = data[key] as ReadonlyArray<{ chatId: string }> | undefined;
    const left = rows?.filter((row) => !absent.has(row.chatId));
    if (!rows || !left || left.length === rows.length) return;
    kept[key] = left as unknown as BackupData[K];
    dropped[key] = rows.length - left.length;
  };
  for (const key of Object.values(ROWS_OF_A_CHAT)) keep(key);
  moduleLogger.warn('Left out the rows of chats that are not here', { chats: [...absent], dropped });
  return kept;
}
