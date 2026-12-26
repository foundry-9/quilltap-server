/**
 * Database Key Manager (dbkey)
 *
 * Manages the ENCRYPTION_MASTER_PEPPER lifecycle using a `.dbkey` file on disk,
 * replacing the older pepper-vault.ts which stored encrypted pepper in SQLite.
 *
 * The `.dbkey` file is a JSON document containing the encrypted pepper, its
 * verification hash, and all the cryptographic parameters needed to decrypt it.
 * File permissions are set to 0o600 (owner read/write only) for security.
 *
 * Lifecycle:
 * - On first run, generates a new pepper and writes it to `quilltap.dbkey`
 * - On subsequent startups, reads and decrypts the pepper from the file
 * - Supports optional user-provided passphrase for additional security
 * - When no passphrase is set, uses an internal passphrase for encryption
 *
 * The file format, the wrap and the unwrap are `./dbkey-file`, the core the
 * CLI shares; this module is the server's state machine around it.
 *
 * IMPORTANT: This module intentionally avoids importing from lib/env.ts,
 * lib/logger.ts, or lib/encryption.ts to prevent circular dependencies
 * and premature env validation. It uses only Node built-ins (crypto)
 * plus the migration logger, the log-file transport and the paths module
 * (neither has problematic dependencies) and the pure `./dbkey-file` core.
 */

import crypto from 'crypto';
import { logger as migrationLogger } from '../../migrations/lib/logger';
import { getDataDir } from '@/lib/paths';
import {
  cacheRuntimePassphrase,
  clearRuntimePassphrase,
} from './passphrase-cache';
import { hashPepper } from './pepper-crypto';
import {
  type DbKeyFileData,
  INTERNAL_PASSPHRASE,
  dbKeyPathFor,
  decryptPepperFromFile,
  readDbKeyFile as readDbKeyFileCore,
  rewrapDbKey,
  writeDbKeyFile,
} from './dbkey-file';
import { getErrorMessage } from '@/lib/error-utils';
import { flushFileTransportsSync } from '@/lib/logging/transports/file';

/**
 * Internal passphrase used when the user opts out of setting a custom one.
 * Exported so the unlock route can use it for passphrase change operations.
 * The file format, the wrap and the unwrap live in `./dbkey-file`.
 */
export { INTERNAL_PASSPHRASE };

// ============================================================================
// Types
// ============================================================================

/**
 * The state of the database key provisioning lifecycle.
 *
 * - `resolved` — Pepper is available in process.env and verified
 * - `needs-setup` — No pepper exists; first-run setup required
 * - `needs-passphrase` — A .dbkey file exists with a user passphrase; unlock required
 * - `needs-vault-storage` — Pepper is set via env var but has no .dbkey file yet
 */
export type DbKeyState =
  | 'resolved'
  | 'needs-setup'
  | 'needs-passphrase'
  | 'needs-vault-storage';

const log = migrationLogger.child({ context: 'dbkey' });

// ============================================================================
// Module State (stored on global to survive module reloads)
// ============================================================================

declare global {
  var __quilltapDbKeyState: DbKeyState | undefined;
  var __quilltapHasUserPassphrase: boolean | undefined;
}

/**
 * Get the current module-level dbkey state.
 * Defaults to 'needs-setup' if not yet initialized.
 */
function getCurrentState(): DbKeyState {
  return global.__quilltapDbKeyState || 'needs-setup';
}

/**
 * Set the module-level dbkey state on the global object.
 */
function setCurrentState(state: DbKeyState): void {
  global.__quilltapDbKeyState = state;
}

/**
 * Force the dbkey state from outside this module. Only the legacy pepper-vault
 * migration needs it: it sets `'needs-vault-storage'` so `storeEnvPepperInDbKey`
 * will write the `.dbkey` file, and `'resolved'` when that write fails but the
 * pepper is already unlocked.
 */
export function overrideDbKeyState(state: DbKeyState): void {
  log.debug('dbkey state overridden by the legacy pepper migration', { state });
  setCurrentState(state);
}

// ============================================================================
// Crypto Helpers (private)
// ============================================================================

/**
 * Generate a cryptographically secure pepper.
 *
 * Produces 32 random bytes encoded as base64, yielding a 44-character string.
 *
 * @returns A new random pepper string
 */
function generatePepper(): string {
  const pepper = crypto.randomBytes(32).toString('base64');
  return pepper;
}

// ============================================================================
// File I/O Helpers (private)
// ============================================================================

/**
 * Read a .dbkey file through the core, answering null instead of throwing.
 *
 * @param filePath - Absolute path to the .dbkey file
 * @returns Parsed DbKeyFileData, or null if the file doesn't exist or is invalid
 */
function readDbKeyFile(filePath: string): DbKeyFileData | null {

  try {
    return readDbKeyFileCore(filePath, log);
  } catch (error) {
    // A file-system error (it carries a `code` such as ENOENT or EACCES)
    // names only the call and the path, and keeps its message. Anything else
    // came from reading the file's contents (JSON.parse's SyntaxError quotes
    // text from the file), so its message is never logged: name the error
    // and say what happened.
    const fsCode = (error as NodeJS.ErrnoException | null)?.code;
    if (typeof fsCode !== 'string') {
      log.error('Failed to read .dbkey file', {
        path: filePath,
        errorName: error instanceof Error ? error.name : typeof error,
        error: error instanceof SyntaxError
          ? 'The key file is not valid JSON.'
          : 'The key file\'s contents could not be read.',
      });
    } else {
      log.error('Failed to read .dbkey file', {
        path: filePath,
        error: getErrorMessage(error),
      });
    }
    return null;
  }
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Get the current database key provisioning state.
 *
 * @returns The current DbKeyState
 */
export function getDbKeyState(): DbKeyState {
  return getCurrentState();
}

/**
 * Get the path to the instance's .dbkey file.
 *
 * @returns Absolute path to `quilltap.dbkey` in the data directory
 */
export function getDbKeyPath(): string {
  return dbKeyPathFor(getDataDir());
}

/**
 * Provision the database key on startup.
 *
 * Determines the pepper state and auto-resolves when possible. This is the
 * main entry point called during application startup (the `provision-db-key` start-up phase)
 * before logger/env imports.
 *
 * Resolution logic:
 * 1. If ENCRYPTION_MASTER_PEPPER env var is set AND .dbkey exists:
 *    verify hash match (fatal on mismatch), return 'resolved'
 * 2. If env var is set but no .dbkey: return 'needs-vault-storage'
 * 3. If no env var but .dbkey exists without passphrase:
 *    decrypt silently, set env, return 'resolved'
 * 4. If no env var but .dbkey exists with passphrase:
 *    return 'needs-passphrase'
 * 5. If neither exists: return 'needs-setup'
 *
 * @returns The resulting DbKeyState after provisioning
 */
export async function provisionDbKey(): Promise<DbKeyState> {
  log.info('Provisioning database key');

  try {
    const dbKeyPath = getDbKeyPath();
    const envPepper = process.env.ENCRYPTION_MASTER_PEPPER || '';
    const fileData = readDbKeyFile(dbKeyPath);

    // Case 1: Env var set + .dbkey file exists
    if (envPepper && fileData) {
      const envHash = hashPepper(envPepper);

      if (envHash === fileData.pepperHash) {
        log.info('DbKey resolved: env var matches stored hash');
        // Only set passphrase flag if not already determined (e.g., by unlockDbKey)
        if (global.__quilltapHasUserPassphrase === undefined) {
          // Env var was provided directly — no passphrase was needed
          global.__quilltapHasUserPassphrase = false;
        }
        setCurrentState('resolved');
        return 'resolved';
      }

      // Hash mismatch — FATAL: pepper was changed externally
      log.error(
        'FATAL: ENCRYPTION_MASTER_PEPPER does not match stored pepper hash in .dbkey file. ' +
        'The pepper has been changed since it was stored. ' +
        'This would cause all encrypted data to become unreadable. ' +
        'Restore the original pepper or delete the .dbkey file to re-initialize.',
        {
          envHashPrefix: envHash.substring(0, 12),
          storedHashPrefix: fileData.pepperHash.substring(0, 12),
          dbKeyPath,
        }
      );
      // This exit does not go through lib/process-lifecycle.ts, so lines the main
      // logger still has queued are written here. Log nothing after it (#1073).
      flushFileTransportsSync();
      process.exit(1);
    }

    // Case 2: Env var set + no .dbkey file
    if (envPepper && !fileData) {
      log.info('Pepper resolved from env var, .dbkey file storage recommended', {
        dbKeyPath,
      });
      global.__quilltapHasUserPassphrase = false;
      setCurrentState('needs-vault-storage');
      return 'needs-vault-storage';
    }

    // Case 3: No env var + .dbkey file exists
    // Always try the internal passphrase first. If it works, no user passphrase
    // was set. If it fails, assume a user passphrase is required.
    if (!envPepper && fileData) {
      const pepper = decryptPepperFromFile(fileData, INTERNAL_PASSPHRASE);

      if (pepper && hashPepper(pepper) === fileData.pepperHash) {
        log.info('DbKey resolved: decrypted from .dbkey file (no passphrase)');
        global.__quilltapHasUserPassphrase = false;
        process.env.ENCRYPTION_MASTER_PEPPER = pepper;
        setCurrentState('resolved');
        return 'resolved';
      }

      // Internal passphrase failed — user passphrase required
      log.info('Internal passphrase did not decrypt .dbkey, user passphrase required');
      global.__quilltapHasUserPassphrase = true;
      setCurrentState('needs-passphrase');
      return 'needs-passphrase';
    }

    // Case 4: No env var + no .dbkey file — first run
    log.info('No database key configured, setup required');
    setCurrentState('needs-setup');
    return 'needs-setup';
  } catch (error) {
    log.error('Error during database key provisioning', {
      error: getErrorMessage(error),
    });
    // If we can't even check the file, fall through to needs-setup
    setCurrentState('needs-setup');
    return 'needs-setup';
  }
}

/**
 * Set up a new database key (first-run).
 *
 * Generates a new pepper, encrypts it with the given passphrase (or the
 * internal passphrase if empty), writes it to the .dbkey file, and sets
 * the pepper in process.env for immediate use.
 *
 * @param passphrase - User-provided passphrase. Empty string means no passphrase.
 * @returns Object containing the generated pepper (shown to user once for backup)
 * @throws {Error} If current state is not 'needs-setup'
 */
export function setupDbKey(passphrase: string): { pepper: string } {
  log.info('Setting up new database key');

  if (getCurrentState() !== 'needs-setup') {
    const currentState = getCurrentState();
    log.error('Cannot setup database key in current state', { currentState });
    throw new Error(`Cannot setup database key in state: ${currentState}`);
  }

  const pepper = generatePepper();
  const hasUserPassphrase = passphrase.length > 0;
  const actualPassphrase = hasUserPassphrase ? passphrase : INTERNAL_PASSPHRASE;
  const dbKeyPath = getDbKeyPath();
  const fileData = rewrapDbKey(readDbKeyFile(dbKeyPath), pepper, actualPassphrase, log);

  writeDbKeyFile(dbKeyPath, fileData, log);

  // Set in process.env so the app can use it immediately
  process.env.ENCRYPTION_MASTER_PEPPER = pepper;
  global.__quilltapHasUserPassphrase = hasUserPassphrase;
  cacheRuntimePassphrase(actualPassphrase);
  setCurrentState('resolved');

  log.info('Database key setup complete', {
    dbKeyPath,
    pepperHashPrefix: fileData.pepperHash.substring(0, 12),
  });

  return { pepper };
}

/**
 * Unlock an existing database key using a passphrase.
 *
 * Reads the .dbkey file, decrypts the pepper with the provided passphrase,
 * verifies the hash matches, and sets the pepper in process.env.
 *
 * @param passphrase - The passphrase used when the key was stored
 * @returns true if unlock succeeded, false if the passphrase was wrong
 * @throws {Error} If current state is not 'needs-passphrase'
 */
export function unlockDbKey(passphrase: string): boolean {
  log.info('Attempting to unlock database key');

  if (getCurrentState() !== 'needs-passphrase') {
    const currentState = getCurrentState();
    log.error('Cannot unlock database key in current state', { currentState });
    throw new Error(`Cannot unlock database key in state: ${currentState}`);
  }

  const dbKeyPath = getDbKeyPath();
  const fileData = readDbKeyFile(dbKeyPath);

  if (!fileData) {
    log.error('No .dbkey file found during unlock', { dbKeyPath });
    return false;
  }

  const pepper = decryptPepperFromFile(fileData, passphrase);

  if (!pepper) {
    log.warn('Database key unlock failed: wrong passphrase');
    return false;
  }

  // Verify hash
  if (hashPepper(pepper) !== fileData.pepperHash) {
    log.error('Database key unlock failed: hash mismatch after decryption', {
      dbKeyPath,
    });
    return false;
  }

  // Success
  process.env.ENCRYPTION_MASTER_PEPPER = pepper;
  global.__quilltapHasUserPassphrase = true;
  cacheRuntimePassphrase(passphrase);
  setCurrentState('resolved');

  log.info('Database key unlocked successfully');
  return true;
}

/**
 * Change the passphrase that protects the .dbkey file(s).
 *
 * This does NOT re-encrypt the database — it only re-wraps the pepper
 * (the actual DB encryption key) in a new .dbkey file with new PBKDF2
 * parameters derived from the new passphrase.
 *
 * Fields outside the wrapping (`minServerVersion` and anything else) are
 * carried across from the old file.
 *
 * @param oldPassphrase - The current passphrase (empty string = no passphrase set)
 * @param newPassphrase - The desired new passphrase (empty string = remove passphrase)
 * @returns Object with `success` boolean and optional `error` message
 */
export function changePassphrase(
  oldPassphrase: string,
  newPassphrase: string
): { success: boolean; error?: string } {
  log.info('Passphrase change requested');

  if (getCurrentState() !== 'resolved') {
    const currentState = getCurrentState();
    log.error('Cannot change passphrase in current state', { currentState });
    return { success: false, error: `Cannot change passphrase in state: ${currentState}` };
  }

  const dbKeyPath = getDbKeyPath();
  const fileData = readDbKeyFile(dbKeyPath);

  if (!fileData) {
    log.error('No .dbkey file found during passphrase change', { dbKeyPath });
    return { success: false, error: 'No .dbkey file found' };
  }

  // Determine the actual old passphrase (empty string → internal sentinel)
  const actualOldPassphrase = oldPassphrase.length > 0 ? oldPassphrase : INTERNAL_PASSPHRASE;

  // Verify the old passphrase can decrypt the pepper
  const pepper = decryptPepperFromFile(fileData, actualOldPassphrase);

  if (!pepper) {
    log.warn('Passphrase change failed: old passphrase incorrect');
    return { success: false, error: 'Current passphrase is incorrect' };
  }

  // Verify hash as additional safety check
  if (hashPepper(pepper) !== fileData.pepperHash) {
    log.error('Passphrase change failed: pepper hash mismatch after decryption');
    return { success: false, error: 'Pepper verification failed' };
  }

  // Re-encrypt with the new passphrase
  const hasNewUserPassphrase = newPassphrase.length > 0;
  const actualNewPassphrase = hasNewUserPassphrase ? newPassphrase : INTERNAL_PASSPHRASE;
  const newFileData = rewrapDbKey(fileData, pepper, actualNewPassphrase, log);

  // One pepper per instance, one .dbkey file. All three databases (main, LLM
  // logs, mount index) open with the same key, unwrapped from this file alone —
  // see the client modules under lib/database/backends/sqlite/, which each read
  // ENCRYPTION_MASTER_PEPPER rather than a key file of their own.
  writeDbKeyFile(dbKeyPath, newFileData, log);
  log.info('.dbkey file updated with new passphrase', { dbKeyPath });

  // Update the cached passphrase state
  global.__quilltapHasUserPassphrase = hasNewUserPassphrase;
  cacheRuntimePassphrase(actualNewPassphrase);

  log.info('Passphrase change completed successfully');
  return { success: true };
}

/**
 * Store an existing env var pepper in a .dbkey file.
 *
 * Used when the pepper is already set via the ENCRYPTION_MASTER_PEPPER
 * environment variable but hasn't been persisted to a .dbkey file yet.
 * Encrypts the pepper with the given passphrase and writes it to disk.
 *
 * @param passphrase - User-provided passphrase. Empty string means no passphrase.
 * @throws {Error} If current state is not 'needs-vault-storage'
 * @throws {Error} If no pepper is found in the environment
 */
export function storeEnvPepperInDbKey(passphrase: string): void {
  log.info('Storing existing pepper in .dbkey file');

  if (getCurrentState() !== 'needs-vault-storage') {
    const currentState = getCurrentState();
    log.error('Cannot store pepper in .dbkey in current state', { currentState });
    throw new Error(`Cannot store pepper in .dbkey file in state: ${currentState}`);
  }

  const pepper = process.env.ENCRYPTION_MASTER_PEPPER;
  if (!pepper) {
    log.error('No pepper in environment to store');
    throw new Error('No pepper in environment to store');
  }

  const actualPassphrase = passphrase.length > 0 ? passphrase : INTERNAL_PASSPHRASE;
  const dbKeyPath = getDbKeyPath();
  const fileData = rewrapDbKey(readDbKeyFile(dbKeyPath), pepper, actualPassphrase, log);

  writeDbKeyFile(dbKeyPath, fileData, log);

  global.__quilltapHasUserPassphrase = passphrase.length > 0;
  cacheRuntimePassphrase(actualPassphrase);
  setCurrentState('resolved');

  log.info('Pepper stored in .dbkey file', {
    dbKeyPath,
    pepperHashPrefix: fileData.pepperHash.substring(0, 12),
  });
}

/**
 * Lock the database key by clearing the pepper from memory.
 *
 * This re-locks the application, requiring the passphrase to be
 * re-entered before the database can be accessed again.
 * Used by the auto-lock idle timer feature.
 */
export function lockDbKey(): void {
  log.info('Locking database key — clearing pepper from memory');
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  clearRuntimePassphrase();
  setCurrentState('needs-passphrase');
}

/**
 * Check whether the user has set a custom passphrase.
 *
 * Returns false when the internal (no-passphrase) sentinel was used,
 * true when the user provided their own passphrase.
 *
 * When the in-memory flag has not been set (e.g. after HMR or if
 * setupDbKey/changePassphrase was called without updating it), this
 * falls back to probing the .dbkey file by attempting decryption with
 * the internal passphrase. The result is cached on the global so the
 * expensive PBKDF2 derivation only runs once.
 *
 * @returns true if a user passphrase protects the .dbkey file
 */
export function getHasUserPassphrase(): boolean {
  if (global.__quilltapHasUserPassphrase !== undefined) {
    return global.__quilltapHasUserPassphrase;
  }

  // Probe the .dbkey file to determine passphrase status inherently
  const dbKeyPath = getDbKeyPath();
  const fileData = readDbKeyFile(dbKeyPath);

  if (!fileData) {
    // No .dbkey file — no passphrase can be set
    global.__quilltapHasUserPassphrase = false;
    return false;
  }

  // Try the internal passphrase — if it works, no user passphrase is set
  const pepper = decryptPepperFromFile(fileData, INTERNAL_PASSPHRASE);
  const hasPassphrase = !(pepper && hashPepper(pepper) === fileData.pepperHash);
  global.__quilltapHasUserPassphrase = hasPassphrase;
  return hasPassphrase;
}
