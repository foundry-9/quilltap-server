/**
 * Reading and logging for the chat ledgers.
 *
 * The ledger tables (`chat_avatar_timeline`, `chat_wardrobe_history`,
 * `chat_disguise_timeline`, `held_mail`) are raw-SQL tables. Their
 * repositories share two pieces besides the restore upsert
 * (`ledger-upsert.ts`):
 *
 * - {@link ledgerLog}: module-tagged logging as a plain wrapper, so a test's
 *   logger mock needs no `child`.
 * - {@link keepValidRows} / {@link readEveryLedgerRow}: a stored row that no
 *   longer validates is skipped (its normaliser logs why) rather than failing
 *   the read, and a backup is told how many it could not carry.
 *
 * @module database/repositories/ledger-rows
 */

import { logger } from '@/lib/logger';

/** Module-tagged debug and warn. */
export interface LedgerLog {
  debug(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
}

/** Logging tagged `module` (a plain wrapper over the logger, not a child). */
export function ledgerLog(module: string): LedgerLog {
  return {
    debug: (message, meta = {}) => logger.debug(message, { module, ...meta }),
    warn: (message, meta = {}) => logger.warn(message, { module, ...meta }),
  };
}

/** The rows `normalize` accepts; it answers null (and logs why) for one it skips. */
export function keepValidRows<Raw, Row>(raw: readonly Raw[], normalize: (row: Raw) => Row | null): Row[] {
  const out: Row[] = [];
  for (const row of raw) {
    const normalized = normalize(row);
    if (normalized !== null) out.push(normalized);
  }
  return out;
}

/**
 * Every row of a table, for a backup: the valid ones, a debug line with the
 * count kept and skipped, and `onSkipped` told how many could not be carried
 * so the manifest names them rather than dropping them unsaid.
 */
export function readEveryLedgerRow<Raw, Row>(
  raw: readonly Raw[],
  normalize: (row: Raw) => Row | null,
  log: LedgerLog,
  message: string,
  opts: { onSkipped?: (skipped: number) => void } = {},
): Row[] {
  const rows = keepValidRows(raw, normalize);
  const skipped = raw.length - rows.length;
  log.debug(message, { rows: rows.length, skipped });
  opts.onSkipped?.(skipped);
  return rows;
}
