/**
 * Migration (retired): import `public/data/files/files.jsonl` into SQLite
 *
 * Before the files lived in the data directory, a source checkout kept them
 * under `<working directory>/public/data/files/`, listed in `files.jsonl`.
 * This migration imported those entries into the `files` table and copied
 * their bytes into the instance's files directory.
 *
 * Retired in 4.20 (#736), with `migrate-to-centralized-data-dir-v1`. It read
 * the working directory, not the instance: any new instance started from a
 * directory that still held a `files.jsonl` was given that directory's
 * files. Nothing has written that layout since before 2.8, the `files` table
 * it wrote to is itself retired (`drop-files-table-v1`, 4.19), and an old
 * installation is moved by hand.
 *
 * The id stays in the registry: databases that ran it have a ledger row for
 * it.
 *
 * Migration ID: migrate-legacy-jsonl-files-v1
 */

import { retiredMigration } from '../lib/retired';

export const migrateLegacyJsonlFilesMigration = retiredMigration({
  id: 'migrate-legacy-jsonl-files-v1',
  description: 'Import legacy JSONL file entries into SQLite and copy files to centralized directory',
  introducedInVersion: '2.12.0',
  dependsOn: ['migrate-to-centralized-data-dir-v1'],
  reason:
    'it imported files from the working directory, which is not the instance\'s own data, into a table that is itself retired',
});
