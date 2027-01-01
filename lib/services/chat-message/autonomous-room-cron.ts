/**
 * Autonomous-room cron helper (4.6 Private Character Rooms)
 *
 * One place that turns a room's `scheduleCron` expression into its next
 * occurrence. Four sites need this — the create route and the edit service
 * (which reject an unparseable expression with the same message), the schedule
 * tick (which seeds/advances `scheduleNextRunAt`) and the turn handler (which
 * recomputes it at run end) — and they used to each hold their own copy of the
 * `new Cron(expr).nextRun(...)` dance and its error shape.
 *
 * Cron evaluation uses `croner` (zero-dep, isomorphic) in the *instance's*
 * local time, matching the daily user-token rollover.
 *
 * @module lib/services/chat-message/autonomous-room-cron
 */

import { Cron } from 'croner';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

export type CronNextRunResult =
  | { ok: true; nextRunAt: string | null }
  | {
      ok: false;
      /** User-facing rejection, e.g. for a 400 or an `invalid_cron` edit result. */
      message: string;
      /** croner's own parse error, for the caller's log line. */
      error: string;
    };

/**
 * Compute the next occurrence of `cron` strictly after `anchor` (default: now)
 * as an ISO timestamp. `nextRunAt` is null when the expression is valid but has
 * no future occurrence; an unparseable expression yields `ok: false` with the
 * shared `Invalid cron expression: …` message.
 */
export function computeNextRunFromCron(cron: string, anchor: Date = new Date()): CronNextRunResult {
  try {
    const next = new Cron(cron).nextRun(anchor);
    return { ok: true, nextRunAt: next ? next.toISOString() : null };
  } catch (error) {
    return {
      ok: false,
      message: `Invalid cron expression: ${cron}`,
      error: getErrorMessage(error),
    };
  }
}

/**
 * The slot a scheduled room is to wait for once its run has ended or been
 * paused at `at`, or null to leave `scheduleNextRunAt` as it is. A slot that
 * came due while the room was running is used up by that run: left where it is,
 * the next tick would begin a new run over the paused one. A slot still to come
 * stands, also one that a manual start has moved on to.
 */
export function slotAfterRun(
  room: { scheduleCron?: string | null; scheduleNextRunAt?: string | null },
  at: Date,
): string | null {
  if (!room.scheduleCron) return null;
  if (room.scheduleNextRunAt && Date.parse(room.scheduleNextRunAt) > at.getTime()) return null;
  const next = computeNextRunFromCron(room.scheduleCron, at);
  if (!next.ok) {
    logger.warn('Autonomous-room: invalid cron expression when a run ended or was paused', {
      context: 'autonomous-room-cron', cronExpr: room.scheduleCron, error: next.error,
    });
    return null;
  }
  logger.debug('Autonomous-room: a slot that came due during the run is used up', {
    context: 'autonomous-room-cron', usedUp: room.scheduleNextRunAt ?? null, nextRunAt: next.nextRunAt,
  });
  return next.nextRunAt;
}
