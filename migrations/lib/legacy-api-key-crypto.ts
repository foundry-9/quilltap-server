/**
 * The pre-3.2 per-key encryption of `api_keys`, for the migrations that undo it.
 *
 * Before 3.2 each API key was stored as three columns (`ciphertext`, `iv`,
 * `authTag`): AES-256-GCM under a key derived from the owning user's id and
 * the master pepper. Since 3.2 the whole database is encrypted and
 * `api_keys.key_value` holds the key itself. Three migrations read the old
 * form (`reencrypt-api-keys-v1`, `drop-api-key-encryption-columns-v1`,
 * `decrypt-api-key-values-v1`); this is their one copy of the scheme.
 *
 * Self-contained on purpose (Node built-ins and `lib/paths` only): migrations
 * run before the app's own modules are safe to load.
 *
 * @module migrations/lib/legacy-api-key-crypto
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getFilesDir } from '../../lib/paths';

export const SINGLE_USER_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 16;
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_DIGEST = 'sha256';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The three stored parts of one encrypted key, each hex. */
export interface LegacyKeyParts {
  ciphertext: string;
  iv: string;
  authTag: string;
}

/** Whether the master pepper the scheme derives its keys from is set. */
export function hasMasterPepper(): boolean {
  return !!process.env.ENCRYPTION_MASTER_PEPPER;
}

function deriveUserKey(userId: string): Buffer {
  const masterPepper = process.env.ENCRYPTION_MASTER_PEPPER || '';
  if (!masterPepper) {
    throw new Error('ENCRYPTION_MASTER_PEPPER environment variable is not set');
  }
  return crypto.pbkdf2Sync(userId, masterPepper, PBKDF2_ITERATIONS, KEY_LENGTH, PBKDF2_DIGEST);
}

export function encryptLegacyApiKey(apiKey: string, userId: string): LegacyKeyParts {
  const key = deriveUserKey(userId);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, new Uint8Array(key), new Uint8Array(iv));
  let ciphertext = cipher.update(apiKey, 'utf8', 'hex');
  ciphertext += cipher.final('hex');
  return { ciphertext, iv: iv.toString('hex'), authTag: cipher.getAuthTag().toString('hex') };
}

/** The key under one user id, or null when the parts do not decrypt under it. */
export function tryDecryptLegacyApiKey(parts: LegacyKeyParts, userId: string): string | null {
  try {
    const key = deriveUserKey(userId);
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      new Uint8Array(key),
      new Uint8Array(Buffer.from(parts.iv, 'hex')),
    );
    decipher.setAuthTag(new Uint8Array(Buffer.from(parts.authTag, 'hex')));
    let decrypted = decipher.update(parts.ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return null;
  }
}

/** The key under the first of `userIds` it decrypts under, or null. */
export function decryptLegacyApiKeyWithAny(
  parts: LegacyKeyParts,
  userIds: readonly string[],
): { apiKey: string; userId: string } | null {
  for (const userId of userIds) {
    const apiKey = tryDecryptLegacyApiKey(parts, userId);
    if (apiKey !== null) return { apiKey, userId };
  }
  return null;
}

/**
 * Stored parts as one JSON value, for a key that could not be decrypted: put
 * in `key_value` when the `iv` and `authTag` columns go, so the parts are not
 * lost with them.
 */
export function packLegacyKeyParts(parts: LegacyKeyParts): string {
  return JSON.stringify({ ciphertext: parts.ciphertext, iv: parts.iv, authTag: parts.authTag });
}

/** The parts a `key_value` holds when it is a value {@link packLegacyKeyParts} wrote, else null. */
export function unpackLegacyKeyParts(value: string | null | undefined): LegacyKeyParts | null {
  if (!value || !value.trimStart().startsWith('{')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { ciphertext, iv, authTag } = parsed as Record<string, unknown>;
  if (typeof ciphertext !== 'string' || typeof iv !== 'string' || typeof authTag !== 'string') return null;
  if (!ciphertext || !iv || !authTag) return null;
  return { ciphertext, iv, authTag };
}

/**
 * User ids this instance had before single-user mode, read from the names of
 * the per-user directories under this instance's own files directory
 * (`<files>/users/<uuid>/`). Only this instance's: the directory comes from
 * `lib/paths`, so `QUILLTAP_DATA_DIR`, `--instance` and every platform are
 * honoured, and another instance's users are never tried.
 */
export function findLegacyUserIds(): string[] {
  const usersDir = path.join(getFilesDir(), 'users');
  if (!fs.existsSync(usersDir)) return [];
  try {
    return fs
      .readdirSync(usersDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== SINGLE_USER_ID && UUID_PATTERN.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}
