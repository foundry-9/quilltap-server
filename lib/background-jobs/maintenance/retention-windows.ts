/**
 * Retention windows for the daily maintenance sweep: the pure half.
 *
 * Most of these are deliberately hardcoded constants — the maintenance tick
 * reaps data that has no bearing on characters, stories, or memories, and the
 * windows below are conservative enough that exposing every one as a tunable
 * would be more rope than value. The exception is the STALE-CHAT window,
 * which IS user-configurable via `instance_settings['dataRetention']` (a
 * key/value row, so no migration was needed). The server resolves it through
 * `resolveStaleChatDays()` in `retention-constants.ts`, which re-exports
 * everything here; the npm CLI, which reads the row itself, uses
 * {@link staleChatDaysFromSetting}.
 *
 * This file imports only the pure `parseJsonOr`, so the CLI's core bundle
 * (`lib/cli-core/`) can carry it. All windows are expressed in days and converted to a cutoff
 * `Date` with {@link retentionCutoff}.
 *
 * @module background-jobs/maintenance/retention-windows
 */

import { parseJsonOr } from '@/lib/utils/safe-json';

/** Completed background jobs are reaped this many days after `completedAt`. */
export const COMPLETED_JOB_RETENTION_DAYS = 7;

/**
 * Dead (retry-exhausted) background jobs are reaped this many days after
 * `completedAt`. Longer than completed jobs because a DEAD row is the only
 * forensic trail for a job that gave up. `FAILED` is the transient
 * between-retries state and is NEVER reaped on a timer.
 */
export const DEAD_JOB_RETENTION_DAYS = 30;

/**
 * A chat is "stale" once it has had no activity for this many days
 * (`lastMessageAt`, fallback `updatedAt`). Only then do we collapse its
 * superseded generated story-backgrounds and chat-scoped avatars down to the
 * currently-referenced ones. Active chats are never touched.
 *
 * This is the FALLBACK default — the effective window is user-configurable
 * (Chat settings → Data Retention). Sweep code must call
 * `resolveStaleChatDays()` instead of reading this constant directly.
 */
export const STALE_CHAT_RETENTION_DAYS = 30;

/** The bounds `DataRetentionSettingsSchema` puts on `staleChatDays`. */
const STALE_CHAT_DAYS_MIN = 1;
const STALE_CHAT_DAYS_MAX = 3650;

/**
 * The stale-chat window a raw `instance_settings['dataRetention']` value
 * gives: its `staleChatDays` when that is an integer from 1 to 3650, else
 * {@link STALE_CHAT_RETENTION_DAYS}. `null` (no row), text that is not JSON,
 * and a value that is not an object all give the default, as the server's
 * schema read does. `retention-windows.test.ts` pins this to
 * `DataRetentionSettingsSchema` over a table of rows.
 */
export function staleChatDaysFromSetting(raw: string | null): number {
  const setting = parseJsonOr<{ staleChatDays?: unknown } | null>(raw, null, isSettingsObject);
  const days = setting?.staleChatDays;
  if (
    typeof days === 'number' &&
    Number.isInteger(days) &&
    days >= STALE_CHAT_DAYS_MIN &&
    days <= STALE_CHAT_DAYS_MAX
  ) {
    return days;
  }
  return STALE_CHAT_RETENTION_DAYS;
}

function isSettingsObject(value: unknown): value is { staleChatDays?: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Closed terminal (Ariel) PTY sessions are reaped this many days after
 * `exitedAt`, along with their transcript files. Sessions still running
 * (`exitedAt IS NULL`) are never touched.
 */
export const CLOSED_TERMINAL_RETENTION_DAYS = 30;

/**
 * A transcript in `logs/terminals/` that no `terminal_sessions` row names is
 * swept once it has gone this long unwritten. The grace covers the spawn
 * window: the PTY manager opens the transcript before it inserts the row.
 */
export const ORPHAN_TERMINAL_TRANSCRIPT_GRACE_MS = 60 * 60 * 1000;

/** Milliseconds in a day — shared cutoff helper denominator. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Convert a retention window in days to an absolute cutoff `Date`. */
export function retentionCutoff(days: number, now: number = Date.now()): Date {
  return new Date(now - days * DAY_MS);
}
