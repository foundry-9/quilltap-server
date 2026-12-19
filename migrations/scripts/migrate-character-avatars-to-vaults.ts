/**
 * Migration (retired): move character avatars (main + history) from
 * `_general/` into each character's database-backed vault under `images/`
 *
 * A 4.4 sweep. For each character with a vault it wrote the character's
 * avatar files into the vault, in the mount index's pre-split shape, pointed
 * the `files` rows at them and archived each source file.
 *
 * Retired in 4.20 (#720). It can only write the mount index as it was before
 * the 4.5 content / link split, and since the split was pulled ahead of the
 * 4.4 provisioning migrations (they depend on
 * `add-doc-mount-file-policy-flags-v1`), it is in place before this sweep's
 * turn on every upgrade path: the sweep stood down with nothing done. An
 * avatar it would have moved is filed by the 4.17 start-up step instead
 * (`settleLegacyFileReferences`): into Quilltap Uploads under `recovered/`,
 * with its metadata and its references rewritten.
 *
 * The id stays in the registry: databases that ran the sweep have a ledger
 * row for it, and `migrate-remaining-general-to-uploads-v1` and
 * `migrate-character-photos-to-vault-v1` depend on it.
 *
 * Migration ID: migrate-character-avatars-to-vaults-v1
 */

import { retiredMigration } from '../lib/retired';

export const migrateCharacterAvatarsToVaultsMigration = retiredMigration({
  id: 'migrate-character-avatars-to-vaults-v1',
  description:
    "Move character avatars (main + history) from `_general/` into each character's database-backed vault under images/",
  // First shipped in 4.4.0 (the label used to say 4.13.0).
  introducedInVersion: '4.4.0',
  dependsOn: [
    'add-character-document-mount-point-field-v1',
    'convert-project-files-to-document-stores-v1',
    'relink-files-to-mount-blobs-v1',
  ],
  reason:
    'it writes the mount index as it was before the 4.5 content / link split, which is always in place by its turn; ' +
    'the 4.17 start-up step files what it would have moved',
});
