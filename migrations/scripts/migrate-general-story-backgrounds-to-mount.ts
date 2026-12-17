/**
 * Migration (retired): move `_general/story-backgrounds/` and root-level
 * `_general/generated_*.webp` into the Lantern Backgrounds mount
 *
 * A 4.4 sweep. For each such file it wrote a blob and a file row into the
 * Lantern Backgrounds store, in the mount index's pre-split shape, pointed
 * the `files` row at it and archived the source directory.
 *
 * Retired in 4.20 (#720). It can only write the mount index as it was before
 * the 4.5 content / link split, and it has to run after
 * `provision-lantern-backgrounds-mount-v1`, which now has to run after the
 * split (through `add-doc-mount-file-policy-flags-v1`). So on every upgrade
 * path the split is in place before this sweep's turn, and the sweep stood
 * down with nothing done. A file it would have moved is filed by the 4.17
 * start-up step instead (`settleLegacyFileReferences`): into Quilltap Uploads
 * under `recovered/`, with its metadata and its references rewritten.
 *
 * The id stays in the registry: databases that ran the sweep have a ledger
 * row for it, and `migrate-remaining-general-to-uploads-v1` depends on it.
 *
 * Migration ID: migrate-general-story-backgrounds-to-mount-v1
 */

import { retiredMigration } from '../lib/retired';

export const migrateGeneralStoryBackgroundsToMountMigration = retiredMigration({
  id: 'migrate-general-story-backgrounds-to-mount-v1',
  description:
    'Move _general/story-backgrounds/ and root-level _general/generated_*.webp into the Lantern Backgrounds mount',
  // First shipped in 4.4.0 (the label used to say 4.13.0).
  introducedInVersion: '4.4.0',
  dependsOn: [
    'provision-lantern-backgrounds-mount-v1',
    'relink-files-to-mount-blobs-v1',
  ],
  reason:
    'it writes the mount index as it was before the 4.5 content / link split, which is always in place by its turn; ' +
    'the 4.17 start-up step files what it would have moved',
});
