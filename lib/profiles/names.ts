/**
 * Profile name rule — one for connection, image and embedding profiles.
 *
 * A profile's name is unique within its kind, case-insensitively and ignoring
 * surrounding whitespace. This module is the single source of truth for the
 * normalization rule, the "append a numeric suffix until it's unique" rule and
 * the sentence a refused name is answered with, shared by the repositories'
 * name checks, the routes, the importer, restore, the owner re-home, the
 * de-dup migrations and the client-side auto-name helpers.
 *
 * Pure, with no imports, so it is client-safe and `architecture/layers.json`
 * places this file in the core layer: the data layer's repositories and owner
 * re-home (`lib/database/rehome-owner-rows.ts`) use the same rule.
 *
 * The matching database guarantee is one expression unique index per kind on
 * `(userId, lower(trim(name)))`: `idx_connection_profiles_userId_name`
 * (`migrations/scripts/add-connection-profile-unique-name-index.ts`) and
 * `idx_image_profiles_userId_name` / `idx_embedding_profiles_userId_name`
 * (`migrations/scripts/add-profile-unique-name-indexes-v1.ts`). SQLite's
 * `lower()` folds ASCII only; this rule folds all case and is checked first,
 * so the index is the backstop.
 *
 * @module profiles/names
 */

/**
 * Normalize a profile name for uniqueness comparison: trimmed + lower-cased.
 * Must stay in lockstep with the `lower(trim(name))` expression indexes.
 */
export const normalizeProfileName = (name: string): string => name.trim().toLowerCase();

/**
 * Return `desired` (trimmed), or `desired (2)`, `desired (3)`, … until the
 * result no longer collides (case-insensitively) with any name in
 * `takenNormalized`. Callers that mint several names in a row should add each
 * returned name's normalized form back into the set before the next call.
 *
 * @param desired The preferred name.
 * @param takenNormalized Set of already-taken names, each pre-normalized via {@link normalizeProfileName}.
 */
export function makeUniqueProfileName(desired: string, takenNormalized: Set<string>): string {
  const base = desired.trim();

  if (!takenNormalized.has(normalizeProfileName(base))) {
    return base;
  }

  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})`;
    if (!takenNormalized.has(normalizeProfileName(candidate))) {
      return candidate;
    }
  }
}

/**
 * The one sentence a create or rename that would take an existing name is
 * refused with (409), for every kind: `A connection profile named "X" already
 * exists`, `An image profile named "X" already exists`.
 *
 * @param noun The kind's noun in lower case ("image profile").
 * @param name The name as the request sent it.
 */
export function profileNameTakenMessage(noun: string, name: string): string {
  const article = /^[aeiou]/i.test(noun) ? 'An' : 'A';
  return `${article} ${noun} named "${name}" already exists`;
}
