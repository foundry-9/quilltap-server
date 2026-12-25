/**
 * The path half of the theme-draft rule (`./location.ts`): the folder's name,
 * and whether a store-relative path lies in it. Pure, so the CLI's core bundle
 * (`lib/cli-core/index.ts`) can carry it. Whether the store is Quilltap
 * General is the other half, and the caller's to ask.
 *
 * @module lib/themes/drafts/folder
 */

import { foldStorePath } from '@/lib/mount-index/store-path-fold';

/** The folder at the root of Quilltap General that holds theme drafts. */
export const THEME_DRAFTS_FOLDER = 'Themes';

/**
 * True when a store-relative path sits under `Themes/` (at any depth below
 * it), compared the way the database store compares paths.
 */
export function isUnderThemeDraftsFolder(relativePath: string): boolean {
  const normalised = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const prefix = `${foldStorePath(THEME_DRAFTS_FOLDER)}/`;
  const folded = foldStorePath(normalised);
  return folded.startsWith(prefix) && folded.length > prefix.length;
}
