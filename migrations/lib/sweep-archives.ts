/**
 * Where the retired 4.4 `_general/` sweeps left a file's bytes.
 *
 * `migrate-general-story-backgrounds-to-mount-v1` and
 * `migrate-remaining-general-to-uploads-v1` (both retired in 4.20, #720)
 * imported the files under `files/_general/` into document stores and then
 * moved the sources into safety-net directories. They moved every source,
 * including one whose import was skipped or failed (#721), so such a file's
 * `files` row kept its `_general/...` storage key while its bytes went to:
 *
 *   - `_general/_uploads_archive/<same relative path>` (the last sweep);
 *   - `_general/story-backgrounds_archive/<name>` for a file under
 *     `_general/story-backgrounds/`, or `story-backgrounds_archive_v2` (and
 *     so on) when the plain name was taken;
 *   - `_general/_generated_archive/<name>` for a `generated_*.webp` at the
 *     top of `_general/`.
 *
 * This module answers one question for the two places that decide what a
 * row with no bytes at its key means: the start-up filing
 * (`lib/startup/settle-legacy-file-references.ts`), which files the archived
 * bytes as the row's, and the `files` table's drop accounting
 * (`file-row-facts-sql.ts`), which waits for it. Synchronous and read-only.
 *
 * @module migrations/lib/sweep-archives
 */

import fs from 'fs';
import path from 'path';

const GENERAL_PREFIX = '_general/';
const UPLOADS_ARCHIVE = '_uploads_archive';
const GENERATED_ARCHIVE = '_generated_archive';
const STORY_BACKGROUNDS = 'story-backgrounds';
/** `story-backgrounds_archive`, a second pass's `_v2`…`_v99`, or past that a UUID suffix. */
const STORY_BACKGROUNDS_ARCHIVE_DIR =
  /^story-backgrounds_archive(?:_v\d+|_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

function isFileWithin(filesDir: string, storageKey: string): boolean {
  try {
    const root = path.resolve(filesDir);
    const resolved = path.resolve(root, storageKey);
    if (!resolved.startsWith(root + path.sep)) return false;
    return fs.statSync(resolved).isFile();
  } catch {
    return false;
  }
}

function storyBackgroundArchiveDirs(filesDir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(filesDir, '_general'), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && STORY_BACKGROUNDS_ARCHIVE_DIR.test(entry.name))
      .map(entry => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The storage keys a sweep could have moved the file at `storageKey` to, in
 * the order they are tried. Empty for a key outside `_general/` or already
 * inside one of the archives.
 */
export function sweepArchiveCandidates(filesDir: string, storageKey: string): string[] {
  const key = storageKey.replace(/\\/g, '/');
  if (!key.startsWith(GENERAL_PREFIX)) return [];
  const relative = key.slice(GENERAL_PREFIX.length);
  const segments = relative.split('/').filter(Boolean);
  if (segments.length === 0 || segments.includes('..')) return [];
  const top = segments[0];
  if (top === UPLOADS_ARCHIVE || top === GENERATED_ARCHIVE || STORY_BACKGROUNDS_ARCHIVE_DIR.test(top)) return [];

  const candidates = [`${GENERAL_PREFIX}${UPLOADS_ARCHIVE}/${segments.join('/')}`];
  if (top === STORY_BACKGROUNDS && segments.length > 1) {
    const rest = segments.slice(1).join('/');
    for (const dir of storyBackgroundArchiveDirs(filesDir)) {
      candidates.push(`${GENERAL_PREFIX}${dir}/${rest}`);
    }
  }
  if (segments.length === 1) {
    candidates.push(`${GENERAL_PREFIX}${GENERATED_ARCHIVE}/${top}`);
  }
  return candidates;
}

/**
 * The storage key of the copy a sweep archived, for a row whose bytes are not
 * at its own key. Null when the bytes are still at the key, when the key is
 * not one a sweep handled, or when no archive holds the file.
 */
export function findSweepArchivedKey(filesDir: string, storageKey: string | null | undefined): string | null {
  if (!storageKey) return null;
  if (isFileWithin(filesDir, storageKey)) return null;
  for (const candidate of sweepArchiveCandidates(filesDir, storageKey)) {
    if (isFileWithin(filesDir, candidate)) return candidate;
  }
  return null;
}
