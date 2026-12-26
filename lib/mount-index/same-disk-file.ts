/**
 * Whether a rename that changes only letter case would land on another file.
 *
 * `notes.md` → `Notes.md` is one file renamed on a case-insensitive disk
 * (macOS, Windows) and may be two files on a case-sensitive one (Linux,
 * Docker). Comparing the names cannot tell which; the disk can: the two
 * paths name the same file exactly when they resolve to the same inode.
 *
 * @module mount-index/same-disk-file
 */

import { promises as fs } from 'fs';

/**
 * A path as a disk that ignores letter case and Unicode form compares it: two
 * paths equal under it may be one file there. Only the disk can say whether
 * they are.
 */
export const foldDiskPath = (p: string): string => p.normalize('NFC').toLowerCase();

/**
 * True when `destAbsolute` exists and is a different file from
 * `sourceAbsolute` — a rename there would replace it. False when nothing is
 * at the destination, or when it is the source under another spelling.
 */
export async function isAnotherFileOnDisk(sourceAbsolute: string, destAbsolute: string): Promise<boolean> {
  let dest;
  try {
    dest = await fs.stat(destAbsolute, { bigint: true });
  } catch {
    return false;
  }
  const source = await fs.stat(sourceAbsolute, { bigint: true });
  return dest.dev !== source.dev || dest.ino !== source.ino;
}
