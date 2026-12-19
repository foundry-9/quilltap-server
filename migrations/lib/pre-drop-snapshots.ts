/**
 * The cleartext snapshots two table drops left on disk, for the migrations
 * that remove them (#752).
 *
 * `drop-outfit-presets-table-v1` (4.5) and `drop-wardrobe-items-table-v1`
 * (4.7) each wrote the table's rows to `<instance>/backup/pre-drop-*.json`
 * before dropping it. The main database is encrypted; these files are not,
 * nothing reads them, and nothing removed them.
 *
 * @module migrations/lib/pre-drop-snapshots
 */

import fs from 'fs';
import path from 'path';
import type { MigrationResult } from '../types';
import { getBaseDataDir } from '../../lib/paths';

export const OUTFIT_PRESETS_SNAPSHOT = 'pre-drop-outfit-presets.json';
export const WARDROBE_ITEMS_SNAPSHOT = 'pre-drop-wardrobe-items.json';

/** `<instance>/backup`, where both drops wrote. */
export function snapshotDir(): string {
  return path.join(getBaseDataDir(), 'backup');
}

export function snapshotPath(fileName: string): string {
  return path.join(snapshotDir(), fileName);
}

/** Remove the `backup/` directory when nothing is left in it. */
export function removeSnapshotDirIfEmpty(): void {
  const dir = snapshotDir();
  if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
}

/** A migration result stamped with its duration and the time. */
export function snapshotResult(
  id: string,
  startTime: number,
  fields: Pick<MigrationResult, 'success' | 'itemsAffected' | 'message' | 'error'>,
): MigrationResult {
  return { id, ...fields, durationMs: Date.now() - startTime, timestamp: new Date().toISOString() };
}
