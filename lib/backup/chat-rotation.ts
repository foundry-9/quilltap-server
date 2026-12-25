/**
 * The turn rotation a restore or a `.qtap` import puts back on a chat.
 *
 * Both create the chat as archived and then replay its transcript through
 * `chats.addMessage`, which keeps the rotation for a live chat: it strikes each
 * speaker from the turn queue and the drawn order, and works out anew who has
 * spoken this cycle. After a replay the three fields describe the replay, so
 * the archived values are written once more when it is done.
 *
 * @module backup/chat-rotation
 */

import { logger } from '@/lib/logger';
import { parseCycleOrder } from '@/lib/chat/turn-manager/cycle-order';
import type { ChatMetadata } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'backup:chat-rotation' });

const ROTATION_FIELDS = ['turnQueue', 'spokenThisCycleParticipantIds', 'cycleOrderParticipantIds'] as const;

type RotationField = (typeof ROTATION_FIELDS)[number];

/**
 * The patch to write after the replay. `chat` is the archived chat as it was
 * created here, so its ids are this instance's: a restore as new data has
 * remapped the seats and these lists together, and a `.qtap` import keeps the
 * seat ids. An id that names no seat of the chat is dropped. A field the
 * archive does not carry is left out, and keeps what the replay made of it.
 */
export function archivedRotationOf(
  chat: Partial<Pick<ChatMetadata, 'id' | 'participants' | RotationField>>,
): Partial<Pick<ChatMetadata, RotationField>> {
  const seats = new Set((chat.participants ?? []).map((seat) => seat.id));
  const patch: Partial<Pick<ChatMetadata, RotationField>> = {};
  let dropped = 0;
  for (const field of ROTATION_FIELDS) {
    const stored = chat[field];
    if (typeof stored !== 'string') continue;
    const ids = parseCycleOrder(stored);
    const seated = ids.filter((id) => seats.has(id));
    dropped += ids.length - seated.length;
    patch[field] = JSON.stringify(seated);
  }
  moduleLogger.debug('Turn rotation to put back after a transcript replay', {
    sourceChatId: chat.id,
    fields: Object.keys(patch),
    droppedIds: dropped,
  });
  return patch;
}
