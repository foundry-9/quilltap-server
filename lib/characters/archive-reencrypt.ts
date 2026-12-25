/**
 * Passphrase-change re-encryption of archive bundles (§4.2c).
 *
 * `changePassphrase` re-wraps `.dbkey` and nothing else; archive bundles in
 * `files/` would silently still want the old passphrase. This second phase
 * enumerates every bundle with a `bundle.json` sidecar
 * (`listArchiveBundles`, lib/characters/archive-bundles), decrypts it with the old passphrase, and
 * re-encrypts it with the new one — including bundles written before archive
 * encryption existed, which are plaintext NDJSON and simply gain a header.
 *
 * The operation is not atomic across files (each is rewritten in place, one
 * at a time), so a partial failure leaves a mixed-passphrase library. The
 * result therefore names exactly which archives still hold the old
 * passphrase, and per-file progress goes to the log. A bundle that already
 * refuses the old passphrase (it predates an *earlier* passphrase change that
 * failed partway) is reported the same way rather than silently skipped.
 */

import { logger } from '@/lib/logger';
import {
  listArchiveBundles,
  readArchiveBundleBytes,
  writeArchiveBundleBytes,
  writeArchiveSidecar,
} from '@/lib/characters/archive-bundles';
import {
  encryptArchive,
  decryptArchive,
  isEncryptedArchive,
  ArchivePassphraseMismatchError,
} from '@/lib/characters/archive-crypto';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

export interface ArchiveReencryptFailure {
  fileId: string;
  filename: string;
  /** Human-readable diagnosis — surfaced verbatim in the settings UI. */
  reason: string;
}

export interface ArchiveReencryptResult {
  /** How many archive bundles exist. */
  total: number;
  /** How many were successfully rewritten under the new passphrase. */
  reencrypted: number;
  /** The archives left holding the old passphrase, by name. */
  failures: ArchiveReencryptFailure[];
}

/**
 * Rewrite every ARCHIVE bundle from `oldPassphrase` to `newPassphrase`.
 * Failures never abort the sweep — every remaining file still gets its
 * attempt, and the result names the ones left behind.
 */
export async function reencryptArchiveBundles(
  oldPassphrase: string,
  newPassphrase: string
): Promise<ArchiveReencryptResult> {
  const archives = await listArchiveBundles();
  logger.debug('Enumerated archive bundles for re-encryption', { total: archives.length });

  const result: ArchiveReencryptResult = {
    total: archives.length,
    reencrypted: 0,
    failures: [],
  };

  if (archives.length === 0) {
    return result;
  }

  logger.info('Re-encrypting archive bundles for passphrase change', {
    total: archives.length,
  });

  for (const [index, file] of archives.entries()) {
    try {
      const bytes = await readArchiveBundleBytes(file.id);
      if (!bytes) {
        throw new Error('the bundle has a record but its bytes are missing from disk');
      }

      // Pre-encryption bundles are plaintext NDJSON; they "decrypt" to
      // themselves and simply gain a header on the way back out.
      const plaintext = isEncryptedArchive(bytes)
        ? decryptArchive(bytes, oldPassphrase)
        : bytes;
      const reencrypted = encryptArchive(plaintext, newPassphrase);

      await writeArchiveBundleBytes(file.id, reencrypted);
      await writeArchiveSidecar({ ...file, size: reencrypted.length, updatedAt: new Date().toISOString() });

      result.reencrypted++;
      logger.info('Archive bundle re-encrypted', {
        fileId: file.id,
        filename: file.originalFilename,
        progress: `${index + 1}/${archives.length}`,
      });
    } catch (error) {
      const reason =
        error instanceof ArchivePassphraseMismatchError
          ? 'does not open with the old passphrase — it predates an earlier passphrase change'
          : publicErrorMessage(error);
      result.failures.push({
        fileId: file.id,
        filename: file.originalFilename,
        reason,
      });
      logger.warn('Archive bundle NOT re-encrypted; it still expects the old passphrase', {
        fileId: file.id,
        filename: file.originalFilename,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('Archive re-encryption pass complete', {
    total: result.total,
    reencrypted: result.reencrypted,
    failed: result.failures.length,
  });

  return result;
}
