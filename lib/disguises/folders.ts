/**
 * Disguise folders — the rules for the operator's filing inside a tier's
 * `Disguises/` folder. The Disguises' rules exactly: the path is the truth, `''`
 * is the root, at most eight segments, `images` reserved at any depth,
 * case-insensitively unique siblings.
 *
 * A binding of the shared rules (`lib/mount-index/item-folders.ts`:
 * `defineItemFolderErrors`, `defineItemFolderFamily`); the rules live once.
 *
 * Client-safe: pure, no server imports.
 *
 * @module lib/disguises/folders
 */

import {
  defineItemFolderErrors,
  defineItemFolderFamily,
  type ItemFolder,
  type ItemFolderRules,
} from '@/lib/mount-index/item-folders';

export {
  folderCrumb,
  folderName,
  folderSegments,
  isSameFolder,
  isUnderFolder,
  joinFolder,
  parentFolder,
  rebaseFolder,
} from '@/lib/mount-index/item-folders';

/** The folder every tier's disguises live under. */
export const DISGUISES_FOLDER = 'Disguises';

/** The deepest an Disguise folder may nest. */
export const DISGUISES_FOLDER_MAX_DEPTH = 8;

/** `Disguises/images/<disguiseId>/` holds portraits. */
export const DISGUISES_RESERVED_FOLDER_SEGMENTS: readonly string[] = ['images'];

/** Where disguise pictures live, under a tier's mount. */
export const DISGUISES_IMAGES_FOLDER = 'Disguises/images';

/** The Disguises' filing rules. */
export const DISGUISES_FOLDER_RULES: ItemFolderRules = {
  root: DISGUISES_FOLDER,
  reserved: DISGUISES_RESERVED_FOLDER_SEGMENTS,
  maxDepth: DISGUISES_FOLDER_MAX_DEPTH,
  noun: 'disguise',
};

const errors = defineItemFolderErrors('Disguises', 'disguise', 'Disguise');

/** A folder path that breaks the rules (a 400 at the route). */
export const DisguiseFolderPathError = errors.FolderPathError;
export type DisguiseFolderPathError = InstanceType<typeof DisguiseFolderPathError>;

/** The folder named doesn't exist (a 404 at the route). */
export const DisguiseFolderNotFoundError = errors.FolderNotFoundError;
export type DisguiseFolderNotFoundError = InstanceType<typeof DisguiseFolderNotFoundError>;

/** The folder change collides with what's already there (a 409 at the route). */
export const DisguiseFolderConflictError = errors.FolderConflictError;
export type DisguiseFolderConflictError = InstanceType<typeof DisguiseFolderConflictError>;

/** A filing request named disguises filed in another tier (a 400 at the route). */
export const DisguiseNotInLocationError = errors.NotInLocationError;
export type DisguiseNotInLocationError = InstanceType<typeof DisguiseNotInLocationError>;

/** A folder as the browser and the folder routes see it. */
export type DisguiseFolder = ItemFolder;

const family = defineItemFolderFamily(DISGUISES_FOLDER_RULES, '.md', errors);

/** A folder an existing disguise carries, in normal form or the root. */
export const normalizeDisguiseFolderPathOrRoot = family.normalizeOrRoot;

/** Resolve an operator's requested folder against the folders a tier already has. */
export const resolveDisguiseFolder = family.resolve;

/** True when `path` is already in normal form. */
export const isValidDisguiseFolderPath = family.isValid;

/** The folder an `Disguises/` document lives in: `Disguises/A/B/x.md` → `A/B`. */
export const folderOfDisguisePath = family.folderOf;

/**
 * True for a document path that can hold an disguise: a `.md` file
 * anywhere under `Disguises/` except under `Disguises/images/`. Whether its
 * frontmatter makes it an disguise is `isDisguiseDocument`'s question.
 */
export const isDisguiseDocumentPath = family.isDocumentPath;

/**
 * True when a store path is inside a `Disguises/` folder at the store's root
 * (any depth, pictures included). The one path test the access gate uses:
 * the doc tools' resolver refuses it to every character, and the link policy
 * closes every file under it (`policyFor`, `lib/doc-edit/document-policy.ts`).
 * ASCII case folded, as store paths are compared.
 */
export function isUnderDisguisesFolder(relativePath: string | null | undefined): boolean {
  if (!relativePath) return false;
  const first = relativePath.replace(/^\/+/, '').split('/')[0] ?? '';
  return first.replace(/[A-Z]/g, (c) => c.toLowerCase()) === 'disguises';
}
