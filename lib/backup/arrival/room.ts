/**
 * Settle an autonomous room that an import or a backup restore brings in.
 *
 * A copy arrives stopped so it never runs or spends money by itself; a replace
 * restore keeps every room and schedule as the backup has them, ending only a
 * run that was under way when the backup was made.
 *
 * @module backup/arrival/room
 */

import { logger } from '@/lib/logger';
import type { ChatMetadataBase } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'backup:arrival:room' });

const CLEARED_RUN = {
  currentRunId: null,
  runStartedAt: null,
  runEndedAt: null,
  runPausedAt: null,
  runPausedAccumMs: 0,
  runTurnsConsumed: 0,
  runTokensConsumed: 0,
  runSpendUSD: 0,
  runMilestonesAnnounced: 0,
} as const;

type ArrivedRoomFields = Partial<
  Pick<ChatMetadataBase, 'id' | 'title' | 'chatType' | 'runState' | 'scheduleCron'>
>;

/**
 * 'copy' is a room that arrives beside what is here, or over one room of it: every
 * `.qtap` import, and Import as New Data. 'replace' is a room of a replace restore.
 */
export function settleArrivedRoom<T extends ArrivedRoomFields>(
  chat: T,
  way: 'copy' | 'replace',
): { chat: T; warning: string | null } {
  if (chat.chatType !== 'autonomous') {
    return { chat, warning: null };
  }

  const title = chat.title ?? '';
  const hasSchedule = Boolean(chat.scheduleCron);

  if (way === 'copy') {
    moduleLogger.debug('Settled arrived autonomous room', {
      ...(chat.id ? { chatId: chat.id } : {}),
      way,
      previousRunState: chat.runState ?? null,
      hasSchedule,
    });
    const warning = hasSchedule
      ? `The autonomous room "${title}" arrived stopped and will not run until you start it. Its schedule begins again then.`
      : `The autonomous room "${title}" arrived stopped and will not run until you start it.`;
    return {
      chat: {
        ...chat,
        ...CLEARED_RUN,
        runState: 'stopped',
        runStateMessage: 'arrival:stopped',
        scheduleNextRunAt: null,
      } as T,
      warning,
    };
  }

  if (chat.runState === 'running') {
    moduleLogger.debug('Settled arrived autonomous room', {
      ...(chat.id ? { chatId: chat.id } : {}),
      way,
      previousRunState: chat.runState,
      hasSchedule,
    });
    const warning = hasSchedule
      ? `The autonomous room "${title}" was in the middle of a run when the backup was made. That run has ended, and the room is idle. Its schedule is as it was.`
      : `The autonomous room "${title}" was in the middle of a run when the backup was made. That run has ended, and the room is idle.`;
    return {
      chat: {
        ...chat,
        ...CLEARED_RUN,
        runState: 'idle',
        runStateMessage: null,
      } as T,
      warning,
    };
  }

  return { chat, warning: null };
}
