/**
 * Item rules — the small pure rules the Wardrobe, the Inventory and the Atlas
 * share; the client-safe part of the item-store kernel
 * (`lib/mount-index/item-store.ts` re-exports it).
 *
 * {@link foldItemName} (`foldName` from `lib/utils/fold-name.ts`) is the one
 * fold for comparing Wardrobe titles, Inventory names and titles and Atlas
 * names as identity. Locale-sensitive
 * folding is never used for identity: under a Turkish locale
 * `toLocaleLowerCase` turns "I" into a dotless "ı", and the uniqueness rule and
 * the matcher could disagree about whether two names are one.
 *
 * Pure and client-safe.
 *
 * @module lib/mount-index/item-rules
 */

import { foldName as foldItemName } from '@/lib/utils/fold-name';
import { sameStorePath } from './store-path-fold';

/**
 * NFC, trimmed, lower-cased without a locale: `foldName`
 * (`lib/utils/fold-name.ts`) under the kernel's name.
 */
export { foldItemName };

/** Matches a trailing ` (copy)` or ` (copy <N>)` suffix, case-insensitive. */
const COPY_SUFFIX = /\s*\(copy(?:\s+\d+)?\)\s*$/i;

/**
 * The title for a duplicated item: `(copy)` appended, escalating to
 * `(copy 2)`, `(copy 3)`, … when earlier copies exist. A trailing `(copy)` /
 * `(copy N)` on the source is stripped first, so duplicating `Shirt (copy)`
 * yields `Shirt (copy 2)` rather than `Shirt (copy) (copy)`. Collision is
 * compared through {@link foldItemName}.
 *
 * @param sourceTitle The title being duplicated.
 * @param existingTitles Titles already in use.
 */
export function nextCopyTitle(sourceTitle: string, existingTitles: string[]): string {
  const base = sourceTitle.replace(COPY_SUFFIX, '').trim() || sourceTitle.trim();
  const taken = new Set(existingTitles.map((t) => foldItemName(t)));

  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${base} (copy)` : `${base} (copy ${n})`;
    if (!taken.has(foldItemName(candidate))) return candidate;
  }
}

/** Anything that may carry the operator's star. Absent reads as not starred. */
export interface Starrable {
  starred?: boolean | null;
}

/**
 * Starred items before the rest: the first key of every item list's ordering
 * (the Wardrobe's and the Inventory's browsers and every picker). Returns
 * 0 for two items alike, so the list's own order decides among them.
 */
export function compareStarredFirst(a: Starrable, b: Starrable): number {
  return Number(b.starred === true) - Number(a.starred === true);
}

/**
 * A list with its starred items moved to the front and its order otherwise
 * kept: for a picker whose list has an order of its own (or none). Never
 * mutates the input.
 */
export function starredFirst<T extends Starrable>(items: readonly T[]): T[] {
  return [...items].sort(compareStarredFirst);
}

/**
 * The one place `archived: boolean` (what the API accepts) becomes
 * `archivedAt: string | null` (what an item stores). Archiving is
 * idempotent — re-archiving keeps the original stamp — and restoring clears
 * it. Returns `null` when the item is already in the requested state, so a
 * caller can skip a pointless rewrite.
 */
export function archivedPatch(
  currentArchivedAt: string | null | undefined,
  archived: boolean,
  now: string,
): { archivedAt: string | null } | null {
  const isArchived = Boolean(currentArchivedAt);
  if (isArchived === archived) return null;
  return { archivedAt: archived ? now : null };
}

/**
 * Which file speaks for each id when several files in one folder claim it
 * (a copy made in the Scriptorium, or the stale half of a case-only rename
 * that predates #224). Returns id → winning path.
 *
 * The rule, in order: a file at the record's own name (`ownPath`, compared
 * by the store's path rule, `sameStorePath` — never `toLowerCase()`) beats
 * one that is not; among files at their own names, the most recently updated
 * record wins (each file of a split case-variant pair sits at its own name, and
 * only the newer one carries the rename); otherwise the first in `parsed`
 * order. `parsed` is expected sorted by path, so the result is stable.
 */
export function chooseIdWinners<R extends { id: string; updatedAt?: string | null }>(
  parsed: ReadonlyArray<{ path: string; record: R }>,
  ownPath: (record: R) => string,
): Map<string, string> {
  const stamp = (record: R): number => {
    const ms = record.updatedAt ? Date.parse(record.updatedAt) : NaN;
    return Number.isNaN(ms) ? -Infinity : ms;
  };
  const best = new Map<string, { path: string; record: R; own: boolean }>();
  for (const entry of parsed) {
    const own = sameStorePath(entry.path, ownPath(entry.record));
    const held = best.get(entry.record.id);
    if (
      !held
      || (own && !held.own)
      || (own && held.own && stamp(entry.record) > stamp(held.record))
    ) {
      best.set(entry.record.id, { ...entry, own });
    }
  }
  return new Map([...best].map(([id, { path }]) => [id, path]));
}
