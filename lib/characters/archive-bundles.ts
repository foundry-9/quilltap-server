/**
 * Character archive bundles on disk, and the `bundle.json` sidecar beside each.
 *
 * An archived character's pruned material is one encrypted `.qtap` bundle at
 * `files/<archiveFileId>/character-archive.qtap` (refactor 4.17 file identity
 * spec §5.7, decision 12). `characters.archiveFileId` is the bundle's id: the
 * name of its directory. Until refactor 4.17 Phase 11 a `files` row of
 * category `ARCHIVE` described the bundle; from Phase 11 what that row held
 * is the sidecar `files/<archiveFileId>/bundle.json`:
 *
 * - `sha256` — the digest of the **plaintext** bundle, which rehydration
 *   verifies after decrypting (a ciphertext digest would change on every
 *   re-encryption);
 * - `size` — the encrypted byte count on disk;
 * - `originalFilename`, `mimeType`, `createdAt`, `updatedAt`.
 *
 * Written by the archive service when it writes a bundle, rewritten by the
 * passphrase re-encryption (`archive-reencrypt.ts`), written for an older
 * bundle by the migrations `move-file-row-facts-onto-links-v1` and
 * `drop-files-table-v1` (from its `ARCHIVE` row, or from the bundle's own
 * bytes when no usable row is left) and by restore (from a backup's sidecar, or an older
 * backup's `ARCHIVE` row). The listing (`GET /api/v1/files?category=ARCHIVE`),
 * the byte routes, the CLI (`packages/quilltap/lib/db-commands.js`, which
 * reads the same file by its own path) and backups read it.
 *
 * This module is the one place that names those paths and that shape. It
 * reads and writes the files directory directly (synchronously where a
 * migration needs it), never through a `files` row.
 *
 * @module characters/archive-bundles
 */

import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getFilesDir } from '@/lib/paths';
import { writeFileAtomic, writeFileAtomicSync } from '@/lib/files/atomic-write';

const LOG_CONTEXT = 'characters.archive-bundles';

/** The bundle's file name inside its directory. */
export const ARCHIVE_BUNDLE_FILENAME = 'character-archive.qtap';
/** The sidecar's file name inside the bundle's directory. */
export const ARCHIVE_SIDECAR_FILENAME = 'bundle.json';
/** What every bundle is served as. */
export const ARCHIVE_BUNDLE_MIME_TYPE = 'application/octet-stream';

/** A bundle id is a UUID: the directory name under `files/`. */
const ARCHIVE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ArchiveBundleSidecarSchema = z.object({
  /** The bundle's id (`characters.archiveFileId`), the directory's name. */
  id: z.string().regex(ARCHIVE_ID),
  /** SHA-256 of the plaintext bundle. */
  sha256: z.string().length(64),
  /** Encrypted bytes on disk. */
  size: z.number().int().nonnegative(),
  originalFilename: z.string().min(1),
  mimeType: z.string().default(ARCHIVE_BUNDLE_MIME_TYPE),
  createdAt: z.string(),
  updatedAt: z.string(),
  /**
   * Retired `files` rows of this character's vault that no live link held
   * when `drop-files-table-v1` dropped the table (refactor 4.17 Phase 11):
   * the archive prune took their links, which the bundle brings back at their
   * preserved ids when the character is rehydrated. Each is the row as the
   * table held it (JSON columns decoded); `readdressRehydratedVault` plans
   * their aliases, meta and facts from them. Absent on most bundles.
   */
  legacyFileRows: z.array(z.record(z.string(), z.unknown())).optional(),
});

export type ArchiveBundleSidecar = z.infer<typeof ArchiveBundleSidecarSchema>;

/** True when `id` can name a bundle directory (a UUID). */
export function isArchiveBundleId(id: string | null | undefined): id is string {
  return typeof id === 'string' && ARCHIVE_ID.test(id);
}

/** The bundle's key relative to `files/` (`<id>/character-archive.qtap`). */
export function archiveBundleKey(id: string): string {
  return `${id}/${ARCHIVE_BUNDLE_FILENAME}`;
}

/** The sidecar's key relative to `files/` (`<id>/bundle.json`). */
export function archiveSidecarKey(id: string): string {
  return `${id}/${ARCHIVE_SIDECAR_FILENAME}`;
}

function assertId(id: string): void {
  if (!isArchiveBundleId(id)) throw new Error(`Not an archive bundle id: ${id}`);
}

/** Absolute path of the bundle, under `filesDir` (default: this instance's). */
export function archiveBundlePath(id: string, filesDir: string = getFilesDir()): string {
  assertId(id);
  return path.join(filesDir, id, ARCHIVE_BUNDLE_FILENAME);
}

/** Absolute path of the sidecar, under `filesDir` (default: this instance's). */
export function archiveSidecarPath(id: string, filesDir: string = getFilesDir()): string {
  assertId(id);
  return path.join(filesDir, id, ARCHIVE_SIDECAR_FILENAME);
}

/** The sidecar's bytes as written: stable key order, a trailing newline. */
export function serializeArchiveSidecar(sidecar: ArchiveBundleSidecar): string {
  const parsed = ArchiveBundleSidecarSchema.parse(sidecar);
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/** Parse a sidecar's text; null (logged) when it is not one. */
export function parseArchiveSidecar(text: string, where: string): ArchiveBundleSidecar | null {
  try {
    const parsed = ArchiveBundleSidecarSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    logger.warn('Archive bundle sidecar does not parse; ignoring it', {
      context: LOG_CONTEXT,
      where,
      issues: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`),
    });
  } catch (error) {
    logger.warn('Archive bundle sidecar is not JSON; ignoring it', { context: LOG_CONTEXT, where, error: getErrorMessage(error) });
  }
  return null;
}

/**
 * The sidecar a retired `ARCHIVE` `files` row describes: what the migration
 * and restore write for a bundle that has none. Pure.
 */
export function archiveSidecarFromLegacyRow(row: {
  id: string;
  sha256: string;
  size: number;
  originalFilename: string;
  mimeType?: string | null;
  createdAt: string;
  updatedAt?: string | null;
}): ArchiveBundleSidecar {
  return ArchiveBundleSidecarSchema.parse({
    id: row.id,
    sha256: row.sha256,
    size: row.size,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType || ARCHIVE_BUNDLE_MIME_TYPE,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt || row.createdAt,
  });
}

/**
 * The sidecar a bundle on disk describes by itself, for a bundle with no
 * sidecar and no `ARCHIVE` row to make one from (refactor 4.17 Phase 11,
 * #674): `sha256` is the digest of the bytes as stored. For an encrypted
 * bundle that is the ciphertext digest, which rehydration accepts and repairs
 * to the plaintext digest after decrypting (the bug 69 self-heal in
 * `archive-service.ts`); for a pre-encryption bundle it is the plaintext
 * digest already. Null when the bundle's bytes are not there. Blocking
 * (migrations); the bytes are hashed in chunks, never read whole.
 */
export function archiveSidecarFromBundleBytesSync(id: string, filesDir?: string): ArchiveBundleSidecar | null {
  if (!isArchiveBundleId(id)) return null;
  const target = archiveBundlePath(id, filesDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const hash = createHash('sha256');
  const fd = fs.openSync(target, 'r');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  const createdAt = (stat.birthtimeMs > 0 ? stat.birthtime : stat.mtime).toISOString();
  const sidecar = ArchiveBundleSidecarSchema.parse({
    id,
    sha256: hash.digest('hex'),
    size: stat.size,
    originalFilename: ARCHIVE_BUNDLE_FILENAME,
    mimeType: ARCHIVE_BUNDLE_MIME_TYPE,
    createdAt,
    updatedAt: stat.mtime.toISOString(),
  });
  logger.debug('Made an archive bundle sidecar from the bundle\'s own bytes', { context: LOG_CONTEXT, archiveFileId: id, size: stat.size });
  return sidecar;
}

/** Write (or replace) a bundle's sidecar. */
export async function writeArchiveSidecar(sidecar: ArchiveBundleSidecar, filesDir?: string): Promise<void> {
  const target = archiveSidecarPath(sidecar.id, filesDir);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await writeFileAtomic(target, serializeArchiveSidecar(sidecar));
  logger.debug('Wrote archive bundle sidecar', { context: LOG_CONTEXT, archiveFileId: sidecar.id, size: sidecar.size });
}

/** {@link writeArchiveSidecar}, blocking (migrations). */
export function writeArchiveSidecarSync(sidecar: ArchiveBundleSidecar, filesDir?: string): void {
  const target = archiveSidecarPath(sidecar.id, filesDir);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomicSync(target, serializeArchiveSidecar(sidecar));
  logger.debug('Wrote archive bundle sidecar', { context: LOG_CONTEXT, archiveFileId: sidecar.id, size: sidecar.size });
}

/** A bundle's sidecar, or null when it has none (or an unreadable one). */
export async function readArchiveSidecar(id: string, filesDir?: string): Promise<ArchiveBundleSidecar | null> {
  if (!isArchiveBundleId(id)) return null;
  const target = archiveSidecarPath(id, filesDir);
  let text: string;
  try {
    text = await fs.promises.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const sidecar = parseArchiveSidecar(text, target);
  return sidecar && sidecar.id === id ? sidecar : null;
}

/** {@link readArchiveSidecar}, blocking (migrations). */
export function readArchiveSidecarSync(id: string, filesDir?: string): ArchiveBundleSidecar | null {
  if (!isArchiveBundleId(id)) return null;
  const target = archiveSidecarPath(id, filesDir);
  let text: string;
  try {
    text = fs.readFileSync(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const sidecar = parseArchiveSidecar(text, target);
  return sidecar && sidecar.id === id ? sidecar : null;
}

/** True when the bundle's bytes are on disk. */
export function archiveBundleExistsSync(id: string, filesDir?: string): boolean {
  if (!isArchiveBundleId(id)) return false;
  try {
    return fs.statSync(archiveBundlePath(id, filesDir)).isFile();
  } catch {
    return false;
  }
}

/** The bundle's (encrypted) bytes, or null when they are gone. */
export async function readArchiveBundleBytes(id: string, filesDir?: string): Promise<Buffer | null> {
  if (!isArchiveBundleId(id)) return null;
  try {
    return await fs.promises.readFile(archiveBundlePath(id, filesDir));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Write (or replace) the bundle's bytes. The sidecar is the caller's to write. */
export async function writeArchiveBundleBytes(id: string, bytes: Buffer, filesDir?: string): Promise<void> {
  const target = archiveBundlePath(id, filesDir);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await writeFileAtomic(target, bytes);
  logger.debug('Wrote archive bundle bytes', { context: LOG_CONTEXT, archiveFileId: id, size: bytes.length });
}

/**
 * The ids of the directories directly under `files/` that can be a bundle's: the
 * ones named by a UUID. Whether one holds a bundle is told by its sidecar.
 */
export async function listArchiveBundleIds(filesDir: string = getFilesDir()): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(filesDir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && isArchiveBundleId(entry.name)).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Every bundle that has a sidecar, newest first: the directories directly
 * under `files/` named by a UUID with a readable `bundle.json`. A directory
 * whose sidecar is missing or unreadable is left out (logged at debug).
 */
export async function listArchiveBundles(filesDir: string = getFilesDir()): Promise<ArchiveBundleSidecar[]> {
  const ids = await listArchiveBundleIds(filesDir);
  if (ids.length === 0) return [];
  const out: ArchiveBundleSidecar[] = [];
  let withoutSidecar = 0;
  for (const id of ids) {
    const sidecar = await readArchiveSidecar(id, filesDir);
    if (sidecar) out.push(sidecar);
    else withoutSidecar++;
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  logger.debug('Listed archive bundles', { context: LOG_CONTEXT, bundles: out.length, withoutSidecar });
  return out;
}

/**
 * Delete a bundle: its bytes, its sidecar and its directory (when nothing
 * else is left in it). Missing pieces are not an error. Returns whether
 * anything was there.
 */
export async function deleteArchiveBundle(id: string, filesDir?: string): Promise<boolean> {
  if (!isArchiveBundleId(id)) return false;
  let removed = false;
  for (const target of [archiveBundlePath(id, filesDir), archiveSidecarPath(id, filesDir)]) {
    try {
      await fs.promises.unlink(target);
      removed = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  try {
    await fs.promises.rmdir(path.dirname(archiveBundlePath(id, filesDir)));
  } catch {
    // Not empty, or already gone: either way the bundle is.
  }
  logger.debug('Deleted archive bundle', { context: LOG_CONTEXT, archiveFileId: id, removed });
  return removed;
}
