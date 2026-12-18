/**
 * Migration: Decrypt API Key Values
 *
 * Decrypts an API key whose `key_value` still holds the three parts of the
 * pre-3.2 per-key encryption, packed as one JSON value
 * (`{ ciphertext, iv, authTag }`). `drop-api-key-encryption-columns-v1`
 * writes that value for a key it could not decrypt, so the parts survive the
 * column drop; this pass tries them again and stores the key itself when one
 * of the known user ids opens it.
 *
 * It never deletes a key, and it never judges a value by how it looks (#722).
 * It used to treat any hex-only `key_value` of 32 characters or more as
 * leftover ciphertext, and, with the `iv` and `authTag` columns long gone,
 * deleted the row: a valid hex-only API key (a 40-hex search key, say) saved
 * on a database where this migration was still unrecorded vanished at the
 * next start. A value that is not the packed JSON form is now left alone, so
 * on a database with nothing packed the migration answers false and the
 * baseline can settle it.
 *
 * Migration ID: decrypt-api-key-values-v1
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
  unpackLegacyKeyParts,
  type LegacyKeyParts,
} from '../lib/legacy-api-key-crypto';

const MIGRATION_ID = 'decrypt-api-key-values-v1';
const LOG_CONTEXT = 'migration.decrypt-api-key-values';

interface PackedKeyRow {
  id: string;
  provider: string | null;
  label: string | null;
  userId: string | null;
  parts: LegacyKeyParts;
}

/** Every key whose `key_value` holds packed encrypted parts. */
function findPackedKeys(): PackedKeyRow[] {
  if (!sqliteTableExists('api_keys')) return [];
  const columns = new Set(getSQLiteTableColumns('api_keys').map((c) => c.name));
  if (!columns.has('key_value')) return [];

  const rows = getSQLiteDatabase()
    .prepare(
      `SELECT id,
              ${columns.has('provider') ? '"provider"' : 'NULL'} AS provider,
              ${columns.has('label') ? '"label"' : 'NULL'} AS label,
              ${columns.has('userId') ? '"userId"' : 'NULL'} AS userId,
              key_value
         FROM api_keys
        WHERE key_value LIKE '{%'`,
    )
    .all() as Array<{
      id: string;
      provider: string | null;
      label: string | null;
      userId: string | null;
      key_value: string | null;
    }>;

  const packed: PackedKeyRow[] = [];
  for (const row of rows) {
    const parts = unpackLegacyKeyParts(row.key_value);
    if (parts) packed.push({ id: row.id, provider: row.provider, label: row.label, userId: row.userId, parts });
  }
  return packed;
}

export const decryptApiKeyValuesMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Decrypt API key values still held as packed encrypted parts',
  introducedInVersion: '3.2.0',
  dependsOn: ['drop-api-key-encryption-columns-v1'],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) {
      return false;
    }
    const packed = findPackedKeys();
    if (packed.length === 0) {
      return false;
    }
    logger.info('Found API keys still held as packed encrypted parts', {
      context: `${LOG_CONTEXT}.shouldRun`,
      count: packed.length,
    });
    return true;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let keysDecrypted = 0;
    const stillEncrypted: string[] = [];

    try {
      const packed = findPackedKeys();

      if (packed.length > 0 && !hasMasterPepper()) {
        return {
          id: MIGRATION_ID,
          success: false,
          itemsAffected: 0,
          message: 'ENCRYPTION_MASTER_PEPPER not set - cannot decrypt keys',
          error: 'ENCRYPTION_MASTER_PEPPER not set',
          durationMs: Date.now() - startTime,
          timestamp: new Date().toISOString(),
        };
      }

      const db = getSQLiteDatabase();
      const legacyUserIds = findLegacyUserIds();
      const updateStmt = db.prepare('UPDATE api_keys SET key_value = ?, updatedAt = ? WHERE id = ?');

      let i = 0;
      for (const key of packed) {
        i++;
        reportProgress(i, packed.length, 'API keys');
        const userIds = [SINGLE_USER_ID];
        if (key.userId && !userIds.includes(key.userId)) userIds.push(key.userId);
        for (const id of legacyUserIds) {
          if (!userIds.includes(id)) userIds.push(id);
        }

        const result = decryptLegacyApiKeyWithAny(key.parts, userIds);
        if (result) {
          updateStmt.run(result.apiKey, new Date().toISOString(), key.id);
          keysDecrypted++;
          logger.info('Decrypted API key value', {
            context: LOG_CONTEXT,
            keyId: key.id,
            provider: key.provider,
            label: key.label,
          });
        } else {
          // Left exactly as it is: the parts are the only copy of the key.
          stillEncrypted.push(`${key.provider ?? 'unknown'}/${key.label ?? key.id}`);
          logger.warn('API key still cannot be decrypted; left as it is', {
            context: LOG_CONTEXT,
            keyId: key.id,
            provider: key.provider,
            label: key.label,
          });
        }
      }

      const messageParts: string[] = [];
      if (keysDecrypted > 0) messageParts.push(`decrypted ${keysDecrypted}`);
      if (stillEncrypted.length > 0) {
        messageParts.push(`${stillEncrypted.length} still encrypted (kept; must be re-entered)`);
      }

      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: keysDecrypted,
        message: messageParts.length > 0 ? `API keys: ${messageParts.join(', ')}` : 'No API keys needed decryption',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('API key value decryption migration failed', {
        context: LOG_CONTEXT,
        error: errorMessage,
      });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: keysDecrypted,
        message: 'Failed to decrypt API key values',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
