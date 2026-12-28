/**
 * The turn rotation a restore or a `.qtap` import puts back on a chat.
 *
 * Both hand it to the replay door (`lib/chat/lines/replay-transcript.ts`),
 * which writes it before the first old line goes in and works out no turn from
 * the lines themselves.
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
 * The rotation to write. `chat` is the archived chat as it was
 * created here, so its ids are this instance's: a restore as new data has
 * remapped the seats and these lists together, and a `.qtap` import keeps the
 * seat ids. An id that names no seat of the chat is dropped. A field the
 * archive does not carry is left out, and the chat has none until the next
 * selection draws it.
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
  moduleLogger.debug('Turn rotation to put back with a replayed transcript', {
    sourceChatId: chat.id,
    fields: Object.keys(patch),
    droppedIds: dropped,
  });
  return patch;
}
