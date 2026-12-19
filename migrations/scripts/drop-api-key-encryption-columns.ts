/**
 * Migration: Drop API Key Encryption Columns
 *
 * Simplifies the api_keys table by removing the per-key encryption that is
 * no longer needed now the whole database is encrypted:
 * - decrypt each key and store the key itself
 * - RENAME COLUMN ciphertext → key_value
 * - DROP COLUMN iv
 * - DROP COLUMN authTag
 *
 * The decrypt happens here, before the two drops and in the same transaction
 * (#723). It used to be left to `decrypt-api-key-values-v1`, which depends on
 * this migration and so always ran after `iv` and `authTag` were gone: every
 * key was then undecryptable and was deleted.
 *
 * A key that does not decrypt under any known user id is not deleted and its
 * parts are not thrown away: `key_value` is given the three parts as one JSON
 * value (`packLegacyKeyParts`), and the user is told which keys to re-enter.
 *
 * SQLite 3.35+ supports ALTER TABLE RENAME COLUMN and DROP COLUMN,
 * and better-sqlite3 bundles SQLite 3.45+, so this is safe.
 *
 * Migration ID: drop-api-key-encryption-columns-v1
 */

import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  getSQLiteTableColumns,
} from '../lib/database-utils';
import {
  SINGLE_USER_ID,
  decryptLegacyApiKeyWithAny,
  findLegacyUserIds,
  hasMasterPepper,
  packLegacyKeyParts,
} from '../lib/legacy-api-key-crypto';

declare global {
  var __quilltapMigrationWarnings: string[] | undefined;
}

const MIGRATION_ID = 'drop-api-key-encryption-columns-v1';
const LOG_CONTEXT = 'migration.drop-api-key-encryption-columns';

/**
 * Check if there is work to do
 */
function needsWork(): boolean {
  if (!isSQLiteBackend()) {
    return false;
  }

  if (!sqliteTableExists('api_keys')) {
    return false;
  }

  const columns = getSQLiteTableColumns('api_keys');

  // Need to run if ciphertext column still exists (needs rename)
  if (columns.some(c => c.name === 'ciphertext')) {
    return true;
  }

  // Need to run if iv or authTag columns still exist (need dropping)
  if (columns.some(c => c.name === 'iv' || c.name === 'authTag')) {
    return true;
  }

  return false;
}

interface EncryptedKeyRow {
  id: string;
  provider: string | null;
  label: string | null;
  userId: string | null;
  value: string | null;
  iv: string | null;
  authTag: string | null;
}

/**
 * Run migration
 */
function runMigration(): MigrationResult {
  const startTime = Date.now();
  let schemaChanges = 0;
  let keysDecrypted = 0;
  const undecryptable: string[] = [];

  try {
    const db = getSQLiteDatabase();
    const columns = new Set(getSQLiteTableColumns('api_keys').map(c => c.name));
    const hasCiphertext = columns.has('ciphertext');
    const hasIv = columns.has('iv');
    const hasAuthTag = columns.has('authTag');
    // The value column under either name: a run interrupted between the rename
    // and the drops (by an earlier build, which did not use a transaction)
    // leaves `key_value` beside `iv` and `authTag`.
    const valueColumn = hasCiphertext ? 'ciphertext' : columns.has('key_value') ? 'key_value' : null;
    const canDecrypt = valueColumn !== null && hasIv && hasAuthTag;

    const rows: EncryptedKeyRow[] = canDecrypt
      ? (db
          .prepare(
            `SELECT id,
                    ${columns.has('provider') ? '"provider"' : 'NULL'} AS provider,
                    ${columns.has('label') ? '"label"' : 'NULL'} AS label,
                    ${columns.has('userId') ? '"userId"' : 'NULL'} AS userId,
                    "${valueColumn}" AS value, "iv" AS iv, "authTag" AS authTag
               FROM api_keys`,
          )
          .all() as EncryptedKeyRow[])
      : [];
    const encrypted = rows.filter((row) => row.value && row.iv && row.authTag);

    if (encrypted.length > 0 && !hasMasterPepper()) {
      const message =
        `${encrypted.length} API key(s) are still encrypted and ENCRYPTION_MASTER_PEPPER is not set; ` +
        'refusing to drop the columns needed to decrypt them';
      logger.error(message, { context: LOG_CONTEXT });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message,
        error: 'ENCRYPTION_MASTER_PEPPER not set',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }

    const legacyUserIds = findLegacyUserIds();
    logger.debug('Decrypting API keys before dropping their encryption columns', {
      context: LOG_CONTEXT,
      encryptedKeys: encrypted.length,
      legacyUserIds: legacyUserIds.length,
    });

    const tx = db.transaction(() => {
      if (encrypted.length > 0) {
        const update = db.prepare(`UPDATE api_keys SET "${valueColumn}" = ? WHERE id = ?`);
        let i = 0;
        for (const row of encrypted) {
          i++;
          reportProgress(i, encrypted.length, 'API keys');
          const parts = { ciphertext: row.value as string, iv: row.iv as string, authTag: row.authTag as string };
          const userIds = [SINGLE_USER_ID];
          if (row.userId && !userIds.includes(row.userId)) userIds.push(row.userId);
          for (const id of legacyUserIds) {
            if (!userIds.includes(id)) userIds.push(id);
          }
          const result = decryptLegacyApiKeyWithAny(parts, userIds);
          if (result) {
            update.run(result.apiKey, row.id);
            keysDecrypted++;
            logger.info('Decrypted API key', {
              context: LOG_CONTEXT,
              keyId: row.id,
              provider: row.provider,
              label: row.label,
            });
          } else {
            // Kept, with the parts that would otherwise go with the columns.
            update.run(packLegacyKeyParts(parts), row.id);
            undecryptable.push(`${row.provider ?? 'unknown'}/${row.label ?? row.id}`);
            logger.warn('API key could not be decrypted; kept with its encrypted parts', {
              context: LOG_CONTEXT,
              keyId: row.id,
              provider: row.provider,
              label: row.label,
            });
          }
        }
      }

      // Rename ciphertext → key_value
      if (hasCiphertext) {
        db.exec('ALTER TABLE api_keys RENAME COLUMN ciphertext TO key_value');
        schemaChanges++;
        logger.info('Renamed ciphertext to key_value in api_keys table', { context: LOG_CONTEXT });
      }

      // Drop iv column
      if (hasIv) {
        db.exec('ALTER TABLE api_keys DROP COLUMN iv');
        schemaChanges++;
        logger.info('Dropped iv column from api_keys table', { context: LOG_CONTEXT });
      }

      // Drop authTag column
      if (hasAuthTag) {
        db.exec('ALTER TABLE api_keys DROP COLUMN authTag');
        schemaChanges++;
        logger.info('Dropped authTag column from api_keys table', { context: LOG_CONTEXT });
      }
    });
    tx();

    if (undecryptable.length > 0) {
      const warning =
        `One regrets to report that certain API keys could not be deciphered during ` +
        `the Great Encryption Migration, and will not work until they are entered afresh ` +
        `in Settings → Connections: ${undecryptable.join(', ')}. ` +
        `Nothing has been thrown away; the old entries remain, sealed as they were.`;
      if (!global.__quilltapMigrationWarnings) {
        global.__quilltapMigrationWarnings = [];
      }
      global.__quilltapMigrationWarnings.push(warning);
      logger.warn('Some API keys could not be decrypted and must be re-entered', {
        context: LOG_CONTEXT,
        keys: undecryptable,
      });
    }

    const parts = [`${schemaChanges} schema changes`];
    if (keysDecrypted > 0) parts.push(`${keysDecrypted} key(s) decrypted`);
    if (undecryptable.length > 0) parts.push(`${undecryptable.length} key(s) could not be decrypted and were kept`);

    return {
      id: MIGRATION_ID,
      success: true,
      itemsAffected: schemaChanges + keysDecrypted,
      message: `Simplified api_keys table: ${parts.join(', ')}`,
      durationMs: Date.now() - startTime,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('Drop API key encryption columns migration failed', {
      context: LOG_CONTEXT,
      error: errorMessage,
    });

    return {
      id: MIGRATION_ID,
      success: false,
      itemsAffected: 0,
      message: `Migration failed: ${errorMessage}`,
      error: errorMessage,
      durationMs: Date.now() - startTime,
      timestamp: new Date().toISOString(),
    };
  }
}

/**
 * Drop API Key Encryption Columns Migration
 */
export const dropApiKeyEncryptionColumnsMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Decrypt API keys, rename ciphertext to key_value and drop iv/authTag columns from api_keys',
  introducedInVersion: '3.2.0',
  dependsOn: ['reencrypt-api-keys-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    return needsWork();
  },

  async run(): Promise<MigrationResult> {
    logger.info('Starting drop API key encryption columns migration', {
      context: LOG_CONTEXT,
    });
    return runMigration();
  },
};
