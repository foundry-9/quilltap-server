/**
 * The one exception to "an archived character's vault lets a file out" (S10.P8).
 * Pure and client-safe: the writers' guard asks it, the replay of a job, and the
 * store browser's menus.
 *
 * @module mount-index/needed-to-wake
 */

import { CHARACTER_PROPERTIES_JSON_PATH } from '@/lib/characters/vault/paths';
import type { StoreOwner, StoreStanding } from './capabilities';
import { foldStorePath } from './store-path-fold';

/**
 * The one file of an archived character's vault that stays there: a wake reads the
 * character before it opens the bundle, and without this file there is no character to
 * read (`hydrateOne`, `lib/characters/vault/hydrate.ts`). Nothing could put it back
 * either, since the vault takes no write and the repair none before the wake.
 */
export const isNeededToWake = (relativePath: string): boolean => foldStorePath(relativePath) === foldStorePath(CHARACTER_PROPERTIES_JSON_PATH);

/**
 * The refusal of any change of that file once it is missing already, as an older version
 * could leave it. Every other refusal says to rehydrate the character first, which is
 * what cannot be done.
 */
export const missingToWake = (mp: Pick<StoreStanding, 'name'>, relativePath: string): string =>
  `The document store "${mp.name}" belongs to an archived character, and its file "${relativePath}", the character's record, is missing, so the character cannot be rehydrated. You can delete the character, or restore it from a backup.`;

/** Why a file may not leave an archived character's vault, or null where it may ({@link isNeededToWake}). */
export function leavingRefusal(mp: Pick<StoreStanding, 'name'>, verb: 'delete' | 'moveOut', relativePath: string, { ownerArchived }: StoreOwner): string | null {
  if (!ownerArchived || !isNeededToWake(relativePath)) return null;
  const what = verb === 'delete' ? `delete "${relativePath}" from` : `move "${relativePath}" out of`;
  return `Cannot ${what} the document store "${mp.name}": it belongs to an archived character, who cannot be rehydrated without this file. Rehydrate the character and try again.`;
}
