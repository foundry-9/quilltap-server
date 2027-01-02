/**
 * Database Encryption Converter
 *
 * Converts an existing plaintext SQLite database to encrypted format using
 * PRAGMA rekey on a temporary working copy, then replaces the original.
 *
 * Working on a copy avoids "database is locked" errors caused by iCloud sync,
 * Spotlight indexing, or other processes that hold file coordination locks on
 * the original database file.
 *
 * 1. Copy the plaintext DB to a backup file (safety net)
 * 2. Copy the plaintext DB to a temporary working file
 * 3. Open the working copy (no external locks), checkpoint WAL, switch to DELETE mode
 * 4. Use PRAGMA rekey to encrypt the working copy in-place
 * 5. Verify the encrypted copy
 * 6. Replace the original with the encrypted copy
 *
 * IMPORTANT: This module uses only Node built-ins and better-sqlite3.
 * It avoids importing from lib/logger.ts or lib/env.ts to prevent
 * circular dependencies during startup.
 *
 * @module lib/startup/db-encryption-converter
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import { logger as migrationLogger } from '../../migrations/lib/logger';
import { getDatabaseEncryptionState } from './db-encryption-state';
import { getErrorMessage } from '@/lib/error-utils';

const log = migrationLogger.child({ context: 'db-encryption-converter' });

declare global {
  var __quilltapEncryptedThisProcess: Set<string> | undefined;
}

/** Databases this process converted: their pre-conversion copy is kept until the next start. */
function convertedThisProcess(): Set<string> {
  if (!globalThis.__quilltapEncryptedThisProcess) {
    globalThis.__quilltapEncryptedThisProcess = new Set();
  }
  return globalThis.__quilltapEncryptedThisProcess;
}

/** Where `convertDatabaseToEncrypted` keeps the database as it was before conversion. */
export function preEncryptionBackupPath(dbPath: string): string {
  return `${dbPath}.pre-sqlcipher.bak`;
}

export type PreEncryptionBackupSweep = 'none' | 'kept' | 'removed';

/**
 * Remove the copy `convertDatabaseToEncrypted` kept of a database before it
 * was encrypted, once the encrypted database has proved itself: the copy
 * survives the start that converted it, and is removed at a later start only
 * if the database file is encrypted and opens with `pepper`. Anything less (no
 * key, a header that cannot be read, a file still unencrypted, an open or a
 * read that fails) keeps it. Never throws.
 */
export function sweepPreEncryptionBackup(dbPath: string, pepper: string): PreEncryptionBackupSweep {
  const backupPath = preEncryptionBackupPath(dbPath);
  if (!fs.existsSync(backupPath)) return 'none';

  if (convertedThisProcess().has(dbPath)) {
    log.debug('Keeping pre-encryption copy until the next start', { dbPath });
    return 'kept';
  }
  if (!pepper || !fs.existsSync(dbPath) || getDatabaseEncryptionState(dbPath) !== 'encrypted') {
    log.debug('Keeping pre-encryption copy: the database is not a verified encrypted file', { dbPath });
    return 'kept';
  }

  let db: InstanceType<typeof Database> | null = null;
  try {
    const keyHex = Buffer.from(pepper, 'base64').toString('hex');
    db = new Database(dbPath, { readonly: true });
    db.pragma(`key = "x'${keyHex}'"`);
    const row = db.prepare('SELECT count(*) AS cnt FROM sqlite_master').get() as { cnt: number };
    db.close();
    db = null;
    if (!row || row.cnt < 1) {
      log.debug('Keeping pre-encryption copy: the encrypted database has no schema', { dbPath });
      return 'kept';
    }
  } catch (error) {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
    log.warn('Keeping pre-encryption copy: the encrypted database did not open with the key', {
      dbPath,
      error: getErrorMessage(error),
    });
    return 'kept';
  }

  try {
    fs.unlinkSync(backupPath);
    log.info('Removed pre-encryption copy after the encrypted database opened cleanly', { dbPath });
    return 'removed';
  } catch (error) {
    log.warn('Could not remove pre-encryption copy', {
      dbPath,
      error: getErrorMessage(error),
    });
    return 'kept';
  }
}

/**
 * Remove WAL and SHM sidecar files for a database.
 */
function removeWalFiles(dbPath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const filePath = dbPath + suffix;
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}

/**
 * Convert a plaintext SQLite database to encrypted format.
 *
 * The pepper is expected to be a base64-encoded 32-byte key. It is converted
 * to a hex string and used as a raw key (x'...' format), which bypasses
 * the cipher's own KDF for maximum performance.
 *
 * On success, a backup of the original plaintext DB is kept at
 * `<name>.pre-sqlcipher.bak` until a later start, when
 * `sweepPreEncryptionBackup` removes it once the encrypted database opens
 * with the key. On failure, the backup is restored.
 *
 * @param dbPath - Absolute path to the plaintext database file
 * @param pepper - Base64-encoded 32-byte encryption key
 * @throws {Error} If conversion fails at any step
 */
export function convertDatabaseToEncrypted(dbPath: string, pepper: string): void {
  const backupPath = preEncryptionBackupPath(dbPath);
  const workingPath = `${dbPath}.encrypting`;
  const keyHex = Buffer.from(pepper, 'base64').toString('hex');

  // A file with nothing in it holds nothing to encrypt. Converting it would
  // write a header into it and keep a copy beside it, and start-up's own
  // check of that file (the mount index gate) must find it as it was left.
  if (fs.statSync(dbPath).size === 0) {
    log.debug('The database file is empty; nothing to encrypt, and it is left as it is', { dbPath });
    return;
  }

  log.info('Starting database encryption conversion', {
    dbPath,
    backupPath,
  });

  let db: InstanceType<typeof Database> | null = null;

  try {
    // Step 1: Create backup of the original (safety net for rollback)
    fs.copyFileSync(dbPath, backupPath);
    convertedThisProcess().add(dbPath);

    // Step 2: Create a working copy that is free of external file locks.
    // iCloud sync, Spotlight, and other macOS services may hold file
    // coordination locks on the original; the working copy avoids those.
    fs.copyFileSync(dbPath, workingPath);

    // Also copy WAL/SHM if they exist so the working copy is consistent
    for (const suffix of ['-wal', '-shm']) {
      const src = dbPath + suffix;
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, workingPath + suffix);
      }
    }

    // Step 3: Open the working copy and checkpoint WAL → DELETE journal mode
    db = new Database(workingPath);
    db.pragma('busy_timeout = 5000');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('journal_mode = DELETE');

    // Remove WAL/SHM from the working copy
    removeWalFiles(workingPath);

    // Step 4: Encrypt the working copy in-place using PRAGMA rekey
    db.pragma(`rekey = "x'${keyHex}'"`);

    // Leave the converted database in TRUNCATE journal mode. The next normal
    // app open will re-apply whatever mode is currently configured (default
    // TRUNCATE; WAL only when SQLITE_WAL_MODE=true), but TRUNCATE is the safe
    // resting state since cloud-synced data directories don't tolerate WAL
    // auxiliary files well.
    db.pragma('journal_mode = TRUNCATE');

    // Step 5: Close
    db.close();
    db = null;

    // Step 6: Verify by reopening with key
    const verifyDb = new Database(workingPath);
    verifyDb.pragma(`key = "x'${keyHex}'"`);
    const result = verifyDb.prepare('SELECT count(*) as cnt FROM sqlite_master').get() as { cnt: number };
    verifyDb.close();

    // Step 7: Replace the original with the encrypted working copy.
    // Remove the original's WAL/SHM files first since the encrypted
    // copy starts fresh with its own WAL.
    removeWalFiles(dbPath);
    fs.renameSync(workingPath, dbPath);

    log.info('Database encryption conversion complete', {
      dbPath,
      backupPath,
      tablesFound: result.cnt,
    });
  } catch (error) {
    log.error('Database encryption conversion failed', {
      dbPath,
      error: getErrorMessage(error),
    });

    // Clean up: close DB if still open
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }

    // Clean up working copy
    try {
      if (fs.existsSync(workingPath)) fs.unlinkSync(workingPath);
      removeWalFiles(workingPath);
    } catch { /* ignore */ }

    // Restore original from backup if it exists
    if (fs.existsSync(backupPath)) {
      try {
        log.warn('Restoring original database from backup after failed conversion');
        fs.copyFileSync(backupPath, dbPath);
      } catch { /* ignore */ }
    }

    throw error;
  }
}
