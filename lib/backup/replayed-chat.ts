/**
 * What a chat's row says once its transcript has been replayed.
 *
 * A SillyTavern import creates the chat and then adds its old lines one by one
 * through `chats.addMessage`, which treats each as said now: it dates
 * `lastMessageAt` and `updatedAt` to the clock and strikes the speaker from the
 * turn rotation. When the last line is in, the caller puts the row right here,
 * in one write. A restore and a `.qtap` import have no need of it: they use the
 * replay door (`lib/chat/lines/replay-transcript.ts`).
 *
 * @module backup/replayed-chat
 */

import { logger } from '@/lib/logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { archivedRotationOf } from './chat-rotation';
import type { ChatMetadata } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'backup:replayed-chat' });

/**
 * Date the chat by its last line and write `archived` with it: the turn
 * rotation the archive carried (`archivedRotationOf`), and its `updatedAt`,
 * which stays the moment of the replay when it is left out.
 *
 * `lastMessageAt` is worked out from the stored lines and never taken from the
 * archive, under the one rule for it (`lib/chat/chat-activity.ts`): null when
 * no character ever spoke, where readers fall back to `createdAt`.
 *
 * @throws when the last line cannot be read, which is not "nobody spoke", or
 *   the row cannot be written. The chat and its lines are in by then, so the
 *   caller reports it and goes on.
 */
export async function settleReplayedChat(
  chats: Pick<RepositoryContainer['chats'], 'getLastPlayedMessageAt' | 'update'>,
  chatId: string,
  archived: ReturnType<typeof archivedRotationOf> & { updatedAt?: string },
): Promise<ChatMetadata | null> {
  const lastMessageAt = await withStrictRepositoryFailures(() => chats.getLastPlayedMessageAt(chatId));
  const settled = await chats.update(chatId, { lastMessageAt, ...archived });
  moduleLogger.debug('Put a replayed chat\'s dates back', {
    chatId,
    lastMessageAt,
    updatedAt: archived.updatedAt,
    fields: Object.keys(archived),
  });
  return settled;
}
