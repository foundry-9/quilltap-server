/**
 * Archive bundle encryption (§4.2c of the character-archive spec).
 *
 * `files/` sits outside every SQLCipher database, so an archive bundle written
 * there in the clear would be the one place a character's mail, photographs
 * and personality live unprotected. Bundles are therefore encrypted with **the
 * same mechanism `.dbkey` uses** — PBKDF2-SHA256 at 600k iterations deriving
 * an AES-256-GCM key from the passphrase — and **never** with
 * `ENCRYPTION_MASTER_PEPPER`: backups are logical and the pepper does not
 * travel with them, so a pepper-encrypted bundle would restore onto a new
 * instance byte-perfect and permanently undecryptable. The passphrase (or the
 * `INTERNAL_PASSPHRASE` constant on a no-passphrase instance) is knowledge
 * that survives the instance, which is the whole point of the artifact.
 *
 * This is deliberately **parity with the database, not more**: on a
 * no-passphrase instance the bundle is protected against casual filesystem
 * access — a sync client indexing `files/`, a stray copy on a shared disk —
 * and not against someone holding the disk and a copy of Quilltap.
 *
 * **Do not reuse the string helpers** (`encryptWithPassphrase`,
 * `encryptPepperWithParams`): both JSON-stringify their input and hex-encode
 * the ciphertext — correct for a 32-byte pepper, catastrophic for a 400 MB
 * bundle. This module is their binary sibling: a small plaintext JSON header
 * (version, KDF params, salt, IV, and a key-verification hash), the raw
 * ciphertext produced through chunked `createCipheriv` updates, and the GCM
 * auth tag appended at the end.
 *
 * On-disk layout (version 1):
 *
 *     bytes 0..7    magic 'QTAPARC1'
 *     bytes 8..11   header length N (uint32 BE)
 *     bytes 12..12+N-1  UTF-8 JSON header
 *     ...           ciphertext
 *     last 16 bytes GCM auth tag
 *
 * The header's `keyHash` (sha256 of the derived key, the `pepperHash`
 * convention from `.dbkey`) lets a wrong passphrase be diagnosed as *"this
 * archive predates your passphrase change"* instead of a bare GCM
 * authentication failure.
 */

import { INTERNAL_PASSPHRASE, getHasUserPassphrase } from '@/lib/startup/dbkey';
import { getRuntimePassphrase } from '@/lib/startup/passphrase-cache';
import {
  ArchiveKeyUnavailableError,
  decryptArchive as decryptArchiveWith,
  encryptArchive as encryptArchiveWith,
} from './archive-format';

// The format, the key derivation and the errors are `./archive-format`, the
// core the CLI shares; this module adds the server's default passphrase.
export {
  ArchiveFormatError,
  ArchiveIntegrityError,
  ArchiveKeyUnavailableError,
  ArchivePassphraseMismatchError,
  isEncryptedArchive,
} from './archive-format';

/**
 * The passphrase archive crypto should use when the caller doesn't supply
 * one: the passphrase this process last proved (deposited by the `.dbkey`
 * flow), or the internal sentinel on a no-passphrase instance.
 */
export function resolveArchivePassphrase(): string {
  const cached = getRuntimePassphrase();
  if (cached !== null) return cached;
  if (!getHasUserPassphrase()) return INTERNAL_PASSPHRASE;
  throw new ArchiveKeyUnavailableError();
}

/**
 * Encrypt an archive bundle. Fresh salt and IV per call; the passphrase
 * defaults to {@link resolveArchivePassphrase}.
 */
export function encryptArchive(plaintext: Buffer, passphrase?: string): Buffer {
  return encryptArchiveWith(plaintext, passphrase ?? resolveArchivePassphrase());
}

/**
 * Decrypt an archive bundle (see `decryptArchive` in `./archive-format`); the
 * passphrase defaults to {@link resolveArchivePassphrase}.
 */
export function decryptArchive(data: Buffer, passphrase?: string): Buffer {
  return decryptArchiveWith(data, passphrase ?? resolveArchivePassphrase());
}
