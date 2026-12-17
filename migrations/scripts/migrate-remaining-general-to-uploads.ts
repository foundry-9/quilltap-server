/**
 * Migration (retired): sweep any remaining files under `_general/` into the
 * Quilltap Uploads mount
 *
 * A 4.4 sweep, the last of three. For every file left under `_general/` it
 * wrote a blob and a file row into Quilltap Uploads, in the mount index's
 * pre-split shape, pointed the `files` row at it and archived the source.
 *
 * Retired in 4.20 (#720). Once the mount index has the 4.5 content / link
 * split its `shouldRun` answered false, since `_general/` is where
 * General-scope documents live and a file there is no leftover; and the split
 * is in place before this sweep's turn on every upgrade path. Unlike its two
 * siblings it was never recorded, so it was asked again at every start. A
 * file it would have moved is filed by the 4.17 start-up step instead
 * (`settleLegacyFileReferences`): into Quilltap Uploads under `recovered/`,
 * with its metadata and its references rewritten.
 *
 * The id stays in the registry: databases that ran the sweep have a ledger
 * row for it, and `move-general-doc-files-to-store-v1` depends on it.
 *
 * Migration ID: migrate-remaining-general-to-uploads-v1
 */

import { retiredMigration } from '../lib/retired';

export const migrateRemainingGeneralToUploadsMigration = retiredMigration({
  id: 'migrate-remaining-general-to-uploads-v1',
  description: 'Sweep any remaining files under _general/ into the Quilltap Uploads mount',
  introducedInVersion: '4.4.0',
  dependsOn: [
    'provision-user-uploads-mount-v1',
    'migrate-general-story-backgrounds-to-mount-v1',
    'migrate-character-avatars-to-vaults-v1',
  ],
  reason:
    'it writes the mount index as it was before the 4.5 content / link split, which is always in place by its turn; ' +
    'the 4.17 start-up step files what it would have moved',
});
