/**
 * Migration (retired): copy a legacy data directory into the instance
 *
 * A 2.8 migration. Quilltap 2.8 moved the default data directory to the
 * platform's own application folder, and this migration copied what it found
 * in `<working directory>/data`, `<working directory>/logs` or
 * `~/.quilltap` into the instance being started.
 *
 * Retired in 4.20 (#736). It could not tell whose data it had found: any
 * instance started from a directory holding `./data/quilltap.db` (a second
 * instance made with `--instance` or `QUILLTAP_DATA_DIR`, say) was given that
 * directory's mount-index and LLM-logs databases, its backups and its logs.
 * Those databases are encrypted under another key, so later migrations and
 * the Scriptorium failed on them. It never copied the main database (the
 * target always existed by its turn, and existing files were skipped), so
 * for a real pre-2.8 directory it marked the data as migrated and the
 * instance came up empty.
 *
 * The start-up phase that copied `~/.quilltap` on macOS and Windows is
 * retired with it. An old directory is now moved by hand; the
 * `notice-legacy-data` start-up phase tells the user when one is waiting
 * (`findUnmovedLegacyHomeData`, `lib/paths.ts`), and the Data Directory help
 * page has the steps.
 *
 * The id stays in the registry: databases that ran it have a ledger row for
 * it, and `migrate-legacy-jsonl-files-v1` depends on it.
 *
 * Migration ID: migrate-to-centralized-data-dir-v1
 */

import { retiredMigration } from '../lib/retired';

export const migrateToCentralizedDataDirMigration = retiredMigration({
  id: 'migrate-to-centralized-data-dir-v1',
  description: 'Migrate legacy data from old locations to platform-specific centralized data directory',
  introducedInVersion: '2.8.0',
  dependsOn: ['create-mount-points-v1'],
  reason:
    'it copied whatever data directory the working directory or the home folder held into the instance being started, ' +
    'without knowing whose it was, and never the main database; an old directory is moved by hand',
});
