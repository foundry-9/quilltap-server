/**
 * Whether the two `align-about-character-id` repair passes may still run.
 *
 * Both were written in April 2026 to repair memories mis-attributed by an
 * extraction bug, and both judge a memory by the names and aliases of the
 * characters, read from `characters.aliases`. The 4.6 vault cutover
 * (`cutover-characters-to-vault-v1`) drops that column. After it:
 *
 *   - with the column gone, the passes' own SELECT fails ("no such column:
 *     aliases") and start-up stops at every boot;
 *   - with the column re-added empty by an unrecorded add-column migration,
 *     the passes run with no aliases and apply the old repair heuristics to
 *     memories current code attributed correctly (#727).
 *
 * So they stand down once the cutover is recorded, and whenever the column is
 * not there.
 *
 * @module migrations/lib/about-character-gate
 */

import { getSQLiteDatabase, sqliteColumnExists } from './database-utils';
import { isMigrationRecordedIn } from './ledger-read';
import { logger } from './logger';

const CHARACTER_VAULT_CUTOVER_ID = 'cutover-characters-to-vault-v1';

/** False when the data these passes read is gone; the reason is logged at debug. */
export function aboutCharacterRepairCanRun(logContext: string): boolean {
  if (!sqliteColumnExists('characters', 'aliases')) {
    logger.debug('characters.aliases is gone; the about-character repair stands down', { context: logContext });
    return false;
  }
  if (isMigrationRecordedIn(getSQLiteDatabase(), CHARACTER_VAULT_CUTOVER_ID)) {
    logger.debug('The character vault cutover is recorded; the about-character repair stands down', {
      context: logContext,
    });
    return false;
  }
  return true;
}
