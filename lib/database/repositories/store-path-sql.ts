/**
 * The one spelling of "same path" and "inside this folder" in SQL for the
 * document-store mount index, shared with the CLI through its core bundle.
 *
 * {@link pathEquals} is the one spelling of "same path in a store": SQLite's
 * `COLLATE NOCASE`, which is the rule the unique `(mountPointId, relativePath
 * COLLATE NOCASE)` index enforces and the only form that index can serve.
 * `LOWER(a) = LOWER(b)` folds the same ASCII letters but cannot use it, and a
 * bare `=` is case-sensitive where the namespace is not (#147). JavaScript
 * that must agree with it folds through `foldStorePath`.
 *
 * {@link pathInside} and {@link pathDirectlyIn} pair with `LIKE ... ESCAPE '\'`
 * on the bare column so SQLite folds ASCII letters (and nothing else) while
 * treating `_`, `%` and `\` in folder names literally.
 *
 * @module database/repositories/store-path-sql
 */

import { LIKE_ESCAPE_CHAR, likeInFolderPattern } from './like-escape';

/**
 * `<column> = ? COLLATE NOCASE` — the one path-equality fragment for the
 * mount index. Binds one parameter.
 */
export function pathEquals(column: string): string {
  return `${column} = ? COLLATE NOCASE`;
}

/**
 * `<column> LIKE ? ESCAPE '\'` — matches paths inside a folder at any depth.
 * Binds one parameter from {@link pathInsideArg}.
 */
export function pathInside(column: string): string {
  return `${column} LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'`;
}

/** The bound parameter for {@link pathInside}. */
export function pathInsideArg(folder: string): string {
  return likeInFolderPattern(folder);
}

/**
 * `<column> LIKE ? ESCAPE '\' AND <column> NOT LIKE ? ESCAPE '\'` — matches
 * paths directly inside a folder (not in subfolders). Binds two parameters
 * from {@link pathDirectlyInArgs}.
 */
export function pathDirectlyIn(column: string): string {
  return `${column} LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}' AND ${column} NOT LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'`;
}

/** The two bound parameters for {@link pathDirectlyIn}. */
export function pathDirectlyInArgs(folder: string): [string, string] {
  const inside = likeInFolderPattern(folder);
  return [inside, `${inside}/%`];
}
