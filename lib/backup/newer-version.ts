/**
 * A backup made by a newer Quilltap than this one.
 *
 * It may hold tables, columns and settings that this version does not know, and
 * would leave out. A replace-mode restore deletes the instance's data first, so
 * it is refused. Import as New Data deletes nothing, so it goes on, with a
 * warning. The version is the one the backup's manifest names; the comparison
 * is the version guard's (`isOlderThanInstance`), so what this version may not
 * open it may not put in place of its own data either.
 *
 * @module backup/newer-version
 */

import packageJson from '@/package.json';
import { logger } from '@/lib/logger';
import { isOlderThanInstance } from '@/lib/utils/semver';
import type { RestoreOptions } from './types';

const moduleLogger = logger.child({ module: 'backup:newer-version' });

/** The manifest is a file from outside, so the field may be anything. */
type VersionedManifest = { appVersion?: unknown } | null | undefined;

/** A restore in replace mode was refused: a newer Quilltap made the backup. */
export class BackupFromNewerVersionError extends Error {
  readonly code = 'BACKUP_FROM_NEWER_VERSION';
  readonly currentVersion = packageJson.version;

  constructor(readonly newerVersion: string) {
    super(
      `This backup was made by Quilltap ${newerVersion}, which is newer than this one (${packageJson.version}). ` +
        'This version cannot read everything a newer one keeps, so your data was not replaced and nothing has been deleted. ' +
        `Update Quilltap to ${newerVersion} or later and try again, or import the backup as new data instead.`,
    );
    this.name = 'BackupFromNewerVersionError';
  }
}

/** The version that made the backup, when it is newer than this one; else null. One that cannot be read counts as older. */
export function newerVersionOf(manifest: VersionedManifest): string | null {
  const madeBy = manifest?.appVersion;
  return typeof madeBy === 'string' && isOlderThanInstance(packageJson.version, madeBy) ? madeBy.trim() : null;
}

/**
 * The gate before a restore touches anything. Throws
 * {@link BackupFromNewerVersionError} for a replace with a backup from a newer
 * Quilltap. For Import as New Data it answers the sentence for the person, and
 * null when there is nothing to say.
 */
export function assertBackupNotNewer(manifest: VersionedManifest, mode: RestoreOptions['mode']): string | null {
  const newerVersion = newerVersionOf(manifest);
  if (newerVersion === null) {
    moduleLogger.debug('The backup is not from a newer version', { mode });
    return null;
  }
  const versions = { mode, newerVersion, currentVersion: packageJson.version };
  if (mode === 'replace') {
    moduleLogger.warn('Refusing to replace with a backup from a newer version', versions);
    throw new BackupFromNewerVersionError(newerVersion);
  }
  moduleLogger.warn('Importing a backup from a newer version; what this one does not know is left out', versions);
  return `This backup was made by Quilltap ${newerVersion}, which is newer than this one (${packageJson.version}). Anything in it that this version does not know was left out.`;
}
