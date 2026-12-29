/**
 * Logging for the chat ledgers.
 *
 * The ledger tables (`chat_avatar_timeline`, `chat_wardrobe_history`,
 * `chat_disguise_timeline`, `held_mail`) are raw-SQL tables. Their
 * repositories share, besides the restore upsert (`ledger-upsert.ts`),
 * {@link ledgerLog}: module-tagged logging as a plain wrapper, so a test's
 * logger mock needs no `child`. A stored row that no longer validates is left
 * out of their lists by `keepSound` (`stored-row.ts`), as in any other.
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
