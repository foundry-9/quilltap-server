/**
 * The daily token budget of the autonomous rooms: one sum for all of them, from
 * the instance's local midnight on.
 *
 * A run in progress is held to it by the turn handler, before and after each
 * turn. A run that is not in progress does not begin, or go on, while the
 * budget is spent: the run-start core and Resume ask {@link dailyBudgetStanding}
 * first. The turn handler alone would not do, because it gives a run that had
 * no near-end warning one last turn, and so each start would be one paid turn.
 *
 * @module lib/services/chat-message/autonomous-room-daily-budget
 */

import { createHash } from 'node:crypto';
import { getErrorMessage } from '@/lib/error-utils';
import { getInstanceSettings } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';

const HANDLER = 'autonomous-room-daily-budget';

/** What Start and Resume answer while the budget is spent. */
export const DAILY_BUDGET_SPENT_MESSAGE =
  'The day’s token budget for autonomous rooms is spent, so nobody may be called upon to speak before midnight. To go on sooner, raise it in Settings, under Games & Tools, Autonomous Rooms.';

/** The last midnight in the instance's local time, when the budget began anew. */
function lastLocalMidnight(now: number): Date {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

/** Every room's tokens since local midnight. Throws when they cannot be read. */
export async function readDailyTokens(now: number): Promise<number> {
  return (await getRepositories().llmLogs.getAutonomousTokenUsageSince(lastLocalMidnight(now).toISOString())).totalTokens;
}

/**
 * Whether a run may begin or go on today. `unknown` when the sum cannot be
 * read: the caller then goes on, and the check before the turn pauses the room
 * with its reason, and calls no model. Throws when the settings cannot be read,
 * which refuses a start; Resume takes it for `unknown`.
 */
export async function dailyBudgetStanding(now: number): Promise<'left' | 'spent' | 'unknown'> {
  const settings = await getInstanceSettings({ require: ['autonomousRoomSettings'] });
  const budget = settings.autonomousRoomSettings?.dailyTokenBudget ?? null;
  if (budget === null) return 'left';
  let spent: number;
  try {
    spent = await readDailyTokens(now);
  } catch (error) {
    logger.warn('Autonomous-room: the day’s use could not be counted; leaving it to the check before the turn', {
      context: HANDLER, budget, error: getErrorMessage(error),
    });
    return 'unknown';
  }
  logger.debug('Autonomous-room: the daily budget was asked for', { context: HANDLER, budget, spent });
  return spent >= budget ? 'spent' : 'left';
}

/**
 * The id of the notice that tells a room its run did not begin today. It is
 * made from the room and the day, so that a second one the same day, after a
 * restart too, finds the first.
 */
export function dailyBudgetNoticeId(chatId: string, now: number): string {
  const day = lastLocalMidnight(now).toISOString();
  const hex = createHash('sha256').update(`autonomous-daily-budget:${chatId}:${day}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Whether the room was paused for the day's budget today, and so was told of it then. */
export function wasPausedForTheDay(
  room: { runState?: string | null; runStateMessage?: string | null; runPausedAt?: string | null },
  now: number,
): boolean {
  return room.runState === 'paused' && room.runStateMessage === 'budget:tokens_user_daily'
    && Date.parse(room.runPausedAt ?? '') >= lastLocalMidnight(now).getTime();
}
