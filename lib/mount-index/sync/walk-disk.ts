/**
 * One read of the target directory, reduced to the same {@link SyncEntry}
 * shape as the store walk.
 *
 * Three rules do most of the work here:
 *
 *   - **Dot-entries are invisible.** A file or folder whose name begins with
 *     `.` is never read, never pushed, and never deleted — which covers
 *     `.DS_Store`, `.git`, the editor's swap files, and the verb's own
 *     manifest. The store walk applies the same rule, so the invisibility is
 *     symmetric: nothing in the store with a dot-path is written out either.
 *     Their paths are listed (`ignored`) for one purpose: a folder that holds
 *     one is not empty and cannot be removed.
 *   - **Sidecars are not entries.** `<file>.description.md` is collected
 *     separately and attached to its partner's `description`. A sidecar with
 *     no partner is a warning.
 *   - **Text-native files are hashed as bytes**, exactly as the store hashes
 *     them, so the two sides' shas are comparable without decoding anything.
 *     A `.md` that is not valid UTF-8 cannot be held verbatim by a database
 *     store and is reported rather than mangled.
 *
 * What is on disk and is in no entry is named (`unreadable`, `collisions`,
 * `notSynced`), because the planner reads a missing entry as a deletion.
 *
 * @module mount-index/sync/walk-disk
 */

import { promises as fs } from 'fs';
import path from 'path';
import { logger } from '@/lib/logger';
import { matchesPattern } from '@/lib/mount-index/scanner';
import { walkTree } from '@/lib/files/walk';
import { isValidUtf8, textNameRequiresText } from '@/lib/mount-index/path-utils';
import { isSidecarPath, parseSidecar, partnerPathFor } from './sidecar';
import { DISK_TEMP_SUFFIX, type SyncEntry, type SyncEntryMap, type WalkedFile } from './types';
import { getErrorMessage } from '@/lib/error-utils';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { publicErrorMessage } from '@/lib/public-error-text';

export interface DiskWalkResult {
  entries: SyncEntryMap;
  warnings: string[];
  /** Disk paths whose own name ends in the sidecar suffix but match nothing. */
  orphanSidecars: string[];
  /** The same files as the walk read them, by the lower-cased path of the file each would describe. */
  orphanSidecarFiles: Map<string, WalkedFile>;
  /**
   * Disk paths that could not be read, or that a database store cannot hold;
   * `.` is the target directory itself. A path here is not absent: the planner
   * leaves it, and everything beneath it, as it is on both sides.
   */
  unreadable: UnreadablePath[];
  /** Disk paths another path differs from only by case: on disk, and in no entry. */
  collisions: string[];
  /** Disk paths that are left out on purpose (excluded, a symbolic link, a device): on disk, and in no entry. */
  notSynced: string[];
  /**
   * Disk paths the sync does not see at all: dot-entries (a dot-folder is listed
   * itself, not what is in it) and the temporary files of an interrupted write.
   * They hold nothing back but the removal of a folder they are in.
   */
  ignored: string[];
}

export interface UnreadablePath {
  relativePath: string;
  kind: 'file' | 'folder';
  /** Why, for the report. */
  reason: string;
}

interface PendingSidecar {
  partnerKey: string;
  file: WalkedFile;
  text: string;
  mtime: string;
}

export async function walkDisk(
  targetPath: string,
  excludePatterns: string[]
): Promise<DiskWalkResult> {
  const entries: SyncEntryMap = new Map();
  const warnings: string[] = [];
  const orphanSidecars: string[] = [];
  const orphanSidecarFiles = new Map<string, WalkedFile>();
  const unreadable: UnreadablePath[] = [];
  const collisions: string[] = [];
  const notSynced: string[] = [];
  const ignored: string[] = [];
  const sidecars: PendingSidecar[] = [];
  /** Lower-cased key → the casing already claimed, so a collision is detectable. */
  const claimed = new Map<string, string>();

  const noteUnreadable = (relativePath: string, kind: 'file' | 'folder', reason = 'the file system would not describe it') => {
    unreadable.push({ relativePath, kind, reason });
    warnings.push(`Could not read ${relativePath === '.' ? 'the target directory' : relativePath}: ${reason}`);
  };

  await walkTree(
    targetPath,
    async ({ name, relativePath, absolutePath, dirent }) => {
      // Dot-entries — and their whole subtree — are as good as absent.
      if (name.startsWith('.')) { ignored.push(relativePath); return false; }
      // A previous run's interrupted write, not a document.
      if (name.endsWith(DISK_TEMP_SUFFIX)) { ignored.push(relativePath); return false; }

      if (excludePatterns.some(pattern => matchesPattern(relativePath, pattern))) {
        notSynced.push(relativePath);
        return false;
      }

      // A symlink is neither followed nor copied: resolving it would let a
      // link inside the target pull bytes from anywhere on the host into the
      // store, and copying it would put the wrong thing on the other side.
      if (dirent.isSymbolicLink()) {
        warnings.push(`${relativePath} is a symbolic link and is skipped`);
        notSynced.push(relativePath);
        return false;
      }

      const key = relativePath.toLowerCase();

      if (dirent.isDirectory()) {
        const stat = await statOrNull(absolutePath);
        if (!stat) { noteUnreadable(relativePath, 'folder'); return false; }
        if (noteCollision(claimed, key, relativePath, entries, warnings)) { collisions.push(relativePath); return false; }
        entries.set(key, {
          relativePath,
          kind: 'folder',
          lastModified: stat.mtime.toISOString(),
          createdAt: birthtimeOf(stat),
        });
        return true;
      }

      if (!dirent.isFile()) { notSynced.push(relativePath); return false; }

      const stat = await statOrNull(absolutePath);
      if (!stat) { noteUnreadable(relativePath, 'file'); return false; }

      let bytes: Buffer;
      try {
        bytes = await fs.readFile(absolutePath);
      } catch (err) {
        logger.warn('[Sync] Could not read a file', { relativePath, error: getErrorMessage(err) });
        noteUnreadable(relativePath, 'file', publicErrorMessage(err));
        return false;
      }

      if (isSidecarPath(relativePath)) {
        // Read as text it would put replacement characters in the caption.
        if (!isValidUtf8(bytes)) {
          noteUnreadable(relativePath, 'file', 'it is not valid UTF-8');
          return false;
        }
        const partner = partnerPathFor(relativePath);
        if (partner) {
          sidecars.push({
            partnerKey: partner.toLowerCase(),
            file: { relativePath, sha256: sha256OfBuffer(bytes) },
            text: parseSidecar(bytes.toString('utf-8')),
            mtime: stat.mtime.toISOString(),
          });
        }
        return false;
      }

      // A database store holds text-native content as a string, so a `.md`
      // that is not valid UTF-8 could not be stored verbatim — and a sync that
      // is not byte-preserving never converges.
      // (A standalone SVG is the exception: one that is not text is a blob.)
      if (textNameRequiresText(relativePath) && !isValidUtf8(bytes)) {
        const reason = 'it has a text extension but is not valid UTF-8; a database store cannot hold it verbatim';
        unreadable.push({ relativePath, kind: 'file', reason });
        warnings.push(`${relativePath} cannot be synced: ${reason}`);
        return false;
      }

      if (noteCollision(claimed, key, relativePath, entries, warnings)) { collisions.push(relativePath); return false; }

      entries.set(key, {
        relativePath,
        kind: 'file',
        sha256: sha256OfBuffer(bytes),
        sizeBytes: bytes.length,
        lastModified: stat.mtime.toISOString(),
        createdAt: birthtimeOf(stat),
      });
      return false;
    },
    {
      separator: 'posix',
      onReadError: (relativeDir, err) => {
        // A target that does not exist yet is not an error — it is an empty
        // side, which is exactly what `--dry-run` against a new path should see.
        // (A real run has already created it by this point.)
        if (relativeDir === '' && err.code === 'ENOENT') return;
        logger.warn('[Sync] Could not read a folder', { relativeDir, error: getErrorMessage(err) });
        noteUnreadable(relativeDir || '.', 'folder', publicErrorMessage(err));
      },
    },
  );

  // Attach every sidecar to its partner. One that matches nothing is reported
  // rather than deleted — it may belong to a file the operator is about to add.
  const seenElsewhere = new Set(
    [...unreadable.map(u => u.relativePath), ...collisions, ...notSynced].map(p => p.toLowerCase())
  );
  for (const sidecar of sidecars) {
    const named = entries.get(sidecar.partnerKey);
    const partner = named?.kind === 'file' ? named : undefined; // a folder has no caption
    if (!partner && seenElsewhere.has(sidecar.partnerKey)) continue; // it is here; its own line says why it is left
    if (!partner) {
      orphanSidecars.push(sidecar.file.relativePath);
      orphanSidecarFiles.set(sidecar.partnerKey, sidecar.file);
      warnings.push(`${sidecar.file.relativePath} describes a file that is not here`);
      continue;
    }
    partner.description = sidecar.text;
    partner.descriptionUpdatedAt = sidecar.mtime;
    partner.sidecar = sidecar.file;
  }

  logger.debug('[Sync] Disk walk complete', {
    targetPath,
    entries: entries.size,
    sidecars: sidecars.length,
    orphanSidecars: orphanSidecars.length,
    unreadable: unreadable.length,
    collisions: collisions.length,
    notSynced: notSynced.length,
    ignored: ignored.length,
  });

  return { entries, warnings, orphanSidecars, orphanSidecarFiles, unreadable, collisions, notSynced, ignored };
}

// ============================================================================
// Helpers
// ============================================================================

async function statOrNull(absolutePath: string) {
  try {
    return await fs.stat(absolutePath);
  } catch {
    return null;
  }
}

/**
 * The creation date, where the platform keeps one.
 *
 * Linux reports `birthtime` as the epoch (or as `ctime`, on filesystems that
 * fake it) rather than admitting it does not know; either answer is worse than
 * none, because it would make every first run plan a `touch` that cannot
 * succeed. The manifest carries the real value in those cases.
 */
function birthtimeOf(stat: import('fs').Stats): string | null {
  const birth = stat.birthtimeMs;
  if (!birth || birth <= 0) return null;
  if (Math.abs(birth - stat.ctimeMs) < 1) return null;
  return new Date(birth).toISOString();
}

/**
 * On a case-sensitive filesystem the target may hold `Notes.md` and `notes.md`
 * side by side. The sync has one key for the two (and the store, whose index is
 * NOCASE, one row, unless the letters are accented), so there is no answer it
 * could apply — both are refused, loudly.
 */
function noteCollision(
  claimed: Map<string, string>,
  key: string,
  relativePath: string,
  entries: SyncEntryMap,
  warnings: string[]
): boolean {
  const already = claimed.get(key);
  if (already === undefined) {
    claimed.set(key, relativePath);
    return false;
  }
  warnings.push(
    `${relativePath} and ${already} differ only by case; a sync cannot keep the two apart, so neither is synced`
  );
  entries.delete(key);
  return true;
}
