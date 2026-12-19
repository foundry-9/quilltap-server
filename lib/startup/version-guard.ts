/**
 * Version Guard
 *
 * Prevents an older version of Quilltap from starting against a database
 * that has been touched by a newer version. This protects against schema
 * and data corruption when accidentally running the wrong binary.
 *
 * The guard uses the `instance_settings` table to track the highest version
 * that has ever written to this database. On startup, if the current version
 * is lower than the stored highest version, the server refuses to proceed.
 *
 * Semver comparison follows standard precedence:
 * - 3.3.0 > 3.3.0-dev.128 (release trumps prerelease of same x.y.z)
 * - 3.4.0-dev.1 > 3.3.0 (higher minor, even as prerelease)
 * - 3.3.0-dev.128 > 3.3.0-dev.38 (higher prerelease number)
 *
 * If no `instance_settings` table exists, the database is assumed to be
 * from version 3.3.0-dev.127 (the last version before this feature).
 */

import semver from 'semver';
import { logger } from '@/lib/logger';
import { getDbKeyPath } from '@/lib/startup/dbkey';
import { readDbKeyFile, writeDbKeyFile } from '@/lib/startup/dbkey-file';
import { startupState } from '@/lib/startup/startup-state';
import { getErrorMessage } from '@/lib/error-utils';

/** Version assumed for databases without an instance_settings table */
const LEGACY_ASSUMED_VERSION = '3.3.0-dev.127';

/** Key used in instance_settings for the highest version */
const HIGHEST_VERSION_KEY = 'highest_app_version';

export type VersionGuardResult = {
  blocked: false;
} | {
  blocked: true;
  currentVersion: string;
  highestVersion: string;
};

/**
 * Check whether the current app version is allowed to run against this database.
 *
 * This runs BEFORE migrations, using the migration database utilities directly.
 * It creates the instance_settings table with CREATE TABLE IF NOT EXISTS so it
 * works even on first run.
 *
 * Bug 65: the migration utilities MUST be reached with `await import(...)`.
 * `migrations/lib/database-utils` is an async module in the bundler's server
 * graph (it imports the instance lock), and a synchronous `require()` of an
 * async module hands back an exports object whose body has never run — every
 * property `undefined`. That silently sent this guard down its catch arm on
 * every boot from 2026-08-12 until this was caught. Never reintroduce a sync
 * require here.
 */
export async function checkVersionGuard(): Promise<VersionGuardResult> {
  const log = logger.child({ module: 'version-guard' });

  try {
    const {
      isSQLiteBackend,
      getSQLiteDatabase,
      sqliteTableExists,
    } = await import('@/migrations/lib/database-utils');

    if (!isSQLiteBackend()) {
      return { blocked: false };
    }

    // Read current version from package.json
    const currentVersion = getAppVersion();
    if (!currentVersion || !semver.valid(currentVersion)) {
      log.warn('Version guard skipped — could not determine valid current version', {
        currentVersion,
      });
      return { blocked: false };
    }

    const db = getSQLiteDatabase();
    const tableExists = sqliteTableExists('instance_settings');

    let storedVersion: string | null = null;

    if (tableExists) {
      // Read the highest version from the table
      const row = db.prepare(
        `SELECT "value" FROM "instance_settings" WHERE "key" = ?`
      ).get(HIGHEST_VERSION_KEY) as { value: string } | undefined;

      storedVersion = row?.value ?? null;
    } else {
      // No instance_settings table — this is a pre-version-guard database.
      // Assume 3.3.0-dev.127 as the baseline.
      storedVersion = LEGACY_ASSUMED_VERSION;

      log.info('No instance_settings table found — assuming legacy version', {
        assumedVersion: LEGACY_ASSUMED_VERSION,
      });
    }

    // No stored version at all (fresh install with the table but no row)
    if (!storedVersion) {
      log.info('No highest version stored — first run with version guard', {
        currentVersion,
      });
      return { blocked: false };
    }

    // Validate the stored version is valid semver
    if (!semver.valid(storedVersion)) {
      log.warn('Stored highest version is not valid semver — skipping guard', {
        storedVersion,
      });
      return { blocked: false };
    }

    // Compare: if current version is less than stored, block
    if (semver.lt(currentVersion, storedVersion)) {
      log.error('Version guard BLOCKED — current version is older than database version', {
        currentVersion,
        highestVersion: storedVersion,
      });
      return {
        blocked: true,
        currentVersion,
        highestVersion: storedVersion,
      };
    }

    return { blocked: false };
  } catch (error) {
    // If the version guard itself fails, log and allow startup to continue.
    // We don't want a bug in the guard to brick the server.
    //
    // But a guard that cannot tell you it is broken is not a guard (bug 65):
    // announce the failure through the migration-warnings channel so it reaches
    // a human instead of dying at `error` level in a log nobody reads.
    const message = getErrorMessage(error);
    log.error('Version guard check failed — allowing startup to proceed', {
      error: message,
    });
    announceGuardFailure(
      `The version guard was unable to complete its inspection at startup, so the House ` +
        `cannot presently vouch that this database has never been opened by a later ` +
        `edition of Quilltap. The doors were opened regardless. Should anything look ` +
        `peculiar, a word to the maintainers would be most welcome. (${message})`,
      log,
    );
    return { blocked: false };
  }
}

/**
 * Push a guard failure into the migration-warnings channel.
 *
 * Never throws: a broken warning path must not turn a non-fatal guard failure
 * into a fatal startup failure.
 */
function announceGuardFailure(warning: string, log: ReturnType<typeof logger.child>): void {
  try {
    startupState.addMigrationWarning(warning);
  } catch (error) {
    log.error('Failed to surface version guard failure to the user', {
      error: getErrorMessage(error),
    });
  }
}

/**
 * Store the current app version as the highest version in instance_settings.
 *
 * Called by the `run-migrations` start-up phase twice: as soon as the first
 * migration of a run is recorded, and after a run that succeeds. The first
 * call is what makes the marker hold after a run that fails or is killed
 * partway: by then this version has changed the schema, and an older version
 * must not open it (#724). The way back from there is the backup made before
 * a backup from before the upgrade, which the version-guard screen says. A
 * start that runs no migration and then fails stores nothing, so it does not
 * block a downgrade.
 *
 * The two calls do not write the same things. The marker in
 * `instance_settings` lives in the database, so restoring the database from
 * a backup takes it back with everything else. `minServerVersion` in the
 * `.dbkey` does not: the key file is no part of a database backup, and the
 * desktop shell reads it before it will launch a server at all. Written at
 * the first call, it would outlive the restore and the shell would go on
 * refusing the previous version against a database that is the previous
 * version's again. So the first call passes `keyFile: false`, and the key
 * file is raised only by the call after a run that succeeded. Until then
 * the server's own guard, reading the database, is what refuses an older
 * version.
 *
 * Bug 65: reached with `await import(...)` for the reason spelled out on
 * `checkVersionGuard` above. A sync `require()` here writes nothing at all —
 * neither the stored version nor `minServerVersion` in the .dbkey.
 */
export async function storeCurrentVersion(options: { keyFile?: boolean } = {}): Promise<void> {
  const log = logger.child({ module: 'version-guard' });
  const raiseKeyFile = options.keyFile !== false;

  try {
    const {
      isSQLiteBackend,
      getSQLiteDatabase,
      sqliteTableExists,
    } = await import('@/migrations/lib/database-utils');

    if (!isSQLiteBackend()) {
      return;
    }

    const currentVersion = getAppVersion();
    if (!currentVersion || !semver.valid(currentVersion)) {
      log.warn('Cannot store version — invalid current version', { currentVersion });
      return;
    }

    const db = getSQLiteDatabase();

    // Ensure the table exists (it should after migrations, but be safe)
    if (!sqliteTableExists('instance_settings')) {
      db.exec(`CREATE TABLE IF NOT EXISTS "instance_settings" (
        "key" TEXT PRIMARY KEY,
        "value" TEXT NOT NULL
      )`);
    }

    db.prepare(
      `INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)
       ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"`
    ).run(HIGHEST_VERSION_KEY, currentVersion);

    log.info('Stored current version in instance_settings', {
      version: currentVersion,
    });

    // Also write minServerVersion into .dbkey files so the shell can
    // reject launches before even opening the database. Not mid-run: see
    // the note above.
    if (raiseKeyFile) {
      storeMinServerVersionInDbKeys(currentVersion, log);
    } else {
      log.debug('Left minServerVersion in the .dbkey as it was; the migration run has not finished', {
        version: currentVersion,
      });
    }
  } catch (error) {
    const message = getErrorMessage(error);
    log.error('Failed to store current version in instance_settings', {
      error: message,
    });
    announceGuardFailure(
      `The House was unable to record which edition of Quilltap last attended this ` +
        `database. Nothing is lost, but the version guard will have less to go on ` +
        `should an older edition come calling. (${message})`,
      log,
    );
  }
}

/**
 * Patch a .dbkey JSON file on disk, setting `minServerVersion` to the given version.
 *
 * Reads the existing JSON, adds/updates the `minServerVersion` field, and writes
 * it back. Preserves all other fields and file permissions (0o600). Reads and
 * writes through the key-file core (`dbkey-file.ts`), so a legacy
 * `hasPassphrase` flag is stripped on the way.
 */
function patchDbKeyFileVersion(filePath: string, version: string, log: ReturnType<typeof logger.child>): void {
  try {
    const data = readDbKeyFile(filePath, log);
    if (!data) {
      return;
    }

    data.minServerVersion = version;
    writeDbKeyFile(filePath, data, log);

    log.info('Wrote minServerVersion to .dbkey file', { path: filePath, minServerVersion: version });
  } catch (error) {
    log.error('Failed to write minServerVersion to .dbkey file', {
      path: filePath,
      error: getErrorMessage(error),
    });
  }
}

/**
 * Write `minServerVersion` into the instance's .dbkey file.
 */
function storeMinServerVersionInDbKeys(version: string, log: ReturnType<typeof logger.child>): void {
  patchDbKeyFileVersion(getDbKeyPath(), version, log);
}

/**
 * Read the app version from package.json at runtime.
 */
function getAppVersion(): string {
  try {
    const fs = require('fs');
    const path = require('path');
    const pkgPath = path.join(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    return pkg.version || 'unknown';
  } catch {
    return 'unknown';
  }
}
