/**
 * Disguise writes — the one place a disguise reaches disk.
 *
 * Every shelf's disguises are `.md` files under a `Disguises/` folder in some
 * mount (a character's vault, a group store, a project store, Quilltap
 * General). A binding of the item-store kernel (`createItemFolderStore`,
 * `lib/mount-index/item-store.ts`) with the Disguises' serialiser —
 * frontmatter, then the four fixed sections — and its scan: each mutation
 * reads the folder, applies the change in memory and re-projects it,
 * serialised per folder. The folder operations are the shared
 * `item-folder-ops.ts` ones.
 *
 * Disguises are never embedded: no write here asks the embedding scheduler
 * for anything, and the link policy (`policyFor`,
 * `lib/doc-edit/document-policy.ts`) closes every file under `Disguises/` to
 * characters and to embedding whatever this writer does.
 *
 * Callers reach this through `resolveDisguiseLocation`
 * (`lib/disguises/location.ts`). A grep-test holds that nothing else binds the
 * folder store for disguises.
 *
 * Server-only.
 *
 * @module lib/disguises/vault-writes
 */

import { serializeFrontmatter } from '@/lib/doc-edit/markdown-parser';
import {
  DISGUISES_FOLDER_RULES,
  DisguiseFolderConflictError,
  DisguiseFolderNotFoundError,
  DisguiseFolderPathError,
  DisguiseNotInLocationError,
  type DisguiseFolder,
} from '@/lib/disguises/folders';
import { DISGUISE_FRONTMATTER_KEYS, type DisguiseRecord } from '@/lib/schemas/disguise.types';
import {
  disguiseFileNameFor,
  hasStableDisguiseId,
  isDisguiseDocument,
  scanDisguiseFolder,
  serializeDisguiseBody,
} from '@/lib/disguises/vault-readers';
import type { VaultFolderMount } from '@/lib/mount-index/item-folder-ops';
import { createItemFolderStore, type ItemDeleteOptions, type ItemPatch, type ItemWriteGuard } from '@/lib/mount-index/item-store';

/** A disguise shelf's folder on disk. */
export type DisguiseMount = VaultFolderMount;

/** One record's change in an {@link updateDisguisesManyInMount} batch. */
export type DisguiseRecordPatch = ItemPatch<DisguiseRecord>;

/** A check run inside the folder's write chain against the current records; it throws to refuse. */
export type DisguiseWriteGuard = ItemWriteGuard<DisguiseRecord>;

/**
 * The file a record serialises to: frontmatter carrying
 * {@link DISGUISE_FRONTMATTER_KEYS} in schema order, then the four sections in
 * fixed order, empty ones omitted.
 */
export function serializeDisguiseRecord(record: DisguiseRecord): string {
  const front: Record<string, unknown> = {};
  const source = record as unknown as Record<string, unknown>;
  for (const key of DISGUISE_FRONTMATTER_KEYS) {
    if (source[key] !== undefined) front[key] = source[key];
  }
  const body = serializeDisguiseBody(record);
  return `${serializeFrontmatter(front)}${body ? `\n${body}` : ''}`;
}

const store = createItemFolderStore<DisguiseRecord>({
  kind: 'disguises',
  rules: DISGUISES_FOLDER_RULES,
  ext: '.md',
  noun: { one: 'disguise', many: 'disguises', idKey: 'disguiseId' },
  fileNameFor: disguiseFileNameFor,
  serialize: serializeDisguiseRecord,
  scan: scanDisguiseFolder,
  isItemDocument: isDisguiseDocument,
  hasStableId: hasStableDisguiseId,
  errors: {
    path: (message) => new DisguiseFolderPathError(message),
    notFound: (folder) => new DisguiseFolderNotFoundError(folder),
    conflict: (folder, message) => new DisguiseFolderConflictError(folder, message),
    notInLocation: (ids) => new DisguiseNotInLocationError(ids),
  },
});

/**
 * Resolve the Disguises folder's mount for a character id, or Quilltap
 * General for `null`. Throws `CharacterArchivedError` for an archived character.
 */
export const resolveDisguiseMount: (characterId: string | null | undefined) => Promise<DisguiseMount | null> = store.resolveMount;

/** Every record in the folder, archived included. */
export const readMountDisguises: (mount: DisguiseMount) => Promise<DisguiseRecord[]> = store.read;

/** Create a record in the folder; `guard` runs inside the write chain first. */
export const createDisguiseInMount = store.create;

/**
 * Patch several records with one read and one projection; the updated records
 * in patch order. A missing id is skipped, or with `requireAll` refuses the
 * batch before anything is written.
 */
export const updateDisguisesManyInMount = store.updateMany;

/** Refuse now what an update of these records would be refused for; write nothing. */
export const guardDisguiseRewritesInMount = store.guardRewrites;

/** Refuse now what a delete of these records would be refused for; write nothing. */
export const guardDisguiseDeleteInMount = store.guardDelete;

/** Delete records from the folder. Returns the ids actually deleted. */
export function deleteDisguisesInMount(
  mount: DisguiseMount,
  ids: readonly string[],
  opts?: ItemDeleteOptions<DisguiseRecord>,
): Promise<string[]> {
  return store.delete(mount, ids, opts);
}

/** Every folder under the shelf's `Disguises/`, with direct disguise counts. */
export const listDisguiseFoldersInMount: (mount: DisguiseMount) => Promise<DisguiseFolder[]> = store.listFolders;

/** Every folder path under the shelf's `Disguises/`. */
export const listDisguiseFolderPathsInMount = store.listFolderPaths;

/** Create a folder (normalised path); an existing one in any casing is answered. */
export const createDisguiseFolderInMount = store.createFolder;

/** Rename a folder in place. */
export const renameDisguiseFolderInMount = store.renameFolder;

/** Delete a folder, sending its disguises and subfolders up to its parent. */
export const deleteDisguiseFolderInMount = store.deleteFolder;
