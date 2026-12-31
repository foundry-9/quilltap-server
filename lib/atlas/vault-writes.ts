/**
 * Atlas writes — the one place an Atlas entry reaches disk.
 *
 * Every tier's entries are `.md` files under an `Atlas/` folder in some mount
 * (a character's vault, a group store, a project store, Quilltap General).
 * A binding of the item-store kernel (`createItemFolderStore`,
 * `lib/mount-index/item-store.ts`) with the Atlas's serialiser — frontmatter
 * then the knowledge as the body — and its scan: each mutation reads the
 * folder, applies the change in memory and re-projects it, serialised per
 * folder. The folder operations are the shared `item-folder-ops.ts` ones.
 *
 * A write re-creates the folder's search chunks without vectors, and recall by
 * sense (`lib/atlas/prompt-section.ts`) finds an entry only by its vector, so
 * every write here asks the embedding scheduler to embed the mount's waiting
 * chunks — best-effort and never awaited: a failure costs recall by sense
 * until the next scan, never the write.
 *
 * Callers reach this through `resolveAtlasLocation` (`lib/atlas/location.ts`).
 * A grep-test holds that nothing else writes a file under `Atlas/`.
 *
 * Server-only.
 *
 * @module lib/atlas/vault-writes
 */

import { serializeFrontmatter } from '@/lib/doc-edit/markdown-parser';
import {
  ATLAS_FOLDER_RULES,
  AtlasEntryNotInLocationError,
  AtlasFolderConflictError,
  AtlasFolderNotFoundError,
  AtlasFolderPathError,
  type AtlasFolder,
} from '@/lib/atlas/folders';
import { ATLAS_FRONTMATTER_KEYS, type AtlasRecord } from '@/lib/schemas/atlas.types';
import {
  atlasFileNameFor,
  hasStableAtlasEntryId,
  isAtlasEntryDocument,
  scanAtlasFolder,
  type AtlasFolderScan,
} from '@/lib/atlas/vault-readers';
import type { VaultFolderMount } from '@/lib/mount-index/item-folder-ops';
import type { ProjectionResult } from '@/lib/mount-index/vault-projection';
import { createItemFolderStore, type ItemDeleteOptions, type ItemPatch, type ItemWriteGuard } from '@/lib/mount-index/item-store';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

/** An Atlas tier's folder on disk. */
export type AtlasMount = VaultFolderMount;

/** One record's change in an {@link updateAtlasManyInMount} batch. */
export type AtlasRecordPatch = ItemPatch<AtlasRecord>;

/** A check run inside the folder's write chain against the current records; it throws to refuse. */
export type AtlasWriteGuard = ItemWriteGuard<AtlasRecord>;

/**
 * The file a record serialises to: frontmatter carrying
 * {@link ATLAS_FRONTMATTER_KEYS} in schema order (`alwaysOn` only when true,
 * the glyph's `emoji` and `svg` only when set),
 * then a blank line and the knowledge verbatim as the body.
 */
export function serializeAtlasRecord(record: AtlasRecord): string {
  const front: Record<string, unknown> = {};
  const source = record as unknown as Record<string, unknown>;
  for (const key of ATLAS_FRONTMATTER_KEYS) {
    // `alwaysOn` is written only when set, so an ordinary entry's file is unchanged by the field.
    if (key === 'alwaysOn' && source[key] !== true) continue;
    // So is the glyph: an entry without one keeps the file it had.
    if ((key === 'emoji' || key === 'svg') && (source[key] === null || source[key] === '')) continue;
    if (source[key] !== undefined) front[key] = source[key];
  }
  const knowledge = record.knowledge?.replace(/\s+$/, '') ?? '';
  return `${serializeFrontmatter(front)}${knowledge ? `\n${knowledge}\n` : ''}`;
}

const store = createItemFolderStore<AtlasRecord>({
  kind: 'atlas',
  rules: ATLAS_FOLDER_RULES,
  ext: '.md',
  noun: { one: 'Atlas entry', many: 'Atlas entries', idKey: 'entryId' },
  fileNameFor: atlasFileNameFor,
  serialize: serializeAtlasRecord,
  scan: scanAtlasFolder,
  isItemDocument: isAtlasEntryDocument,
  hasStableId: hasStableAtlasEntryId,
  errors: {
    path: (message) => new AtlasFolderPathError(message),
    notFound: (folder) => new AtlasFolderNotFoundError(folder),
    conflict: (folder, message) => new AtlasFolderConflictError(folder, message),
    notInLocation: (ids) => new AtlasEntryNotInLocationError(ids),
  },
});

/** Ask for the mount's waiting chunks to be embedded. Never throws, never awaited. */
function scheduleAtlasEmbedding(mount: AtlasMount): void {
  void import('@/lib/mount-index/embedding-scheduler')
    .then(({ enqueueEmbeddingJobsForMountPoint }) => enqueueEmbeddingJobsForMountPoint(mount.mountPointId))
    .then((enqueued) => {
      logger.debug('[AtlasWrites] Asked for the Atlas chunks to be embedded', {
        mountPointId: mount.mountPointId,
        enqueued,
        context: 'atlas',
      });
    })
    .catch((error) => {
      logger.warn('[AtlasWrites] Could not queue embeddings after an Atlas write; recall by sense waits for the next scan', {
        mountPointId: mount.mountPointId,
        context: 'atlas',
        error: getErrorMessage(error),
      });
    });
}

/** Wrap a write so the mount's chunks are queued for embedding once it lands. */
function embedAfter<A extends unknown[], R>(
  write: (mount: AtlasMount, ...rest: A) => Promise<R>,
): (mount: AtlasMount, ...rest: A) => Promise<R> {
  return async (mount, ...rest) => {
    const result = await write(mount, ...rest);
    scheduleAtlasEmbedding(mount);
    return result;
  };
}

/**
 * Resolve the Atlas folder's mount for a character id, or Quilltap General
 * for `null`. Throws `CharacterArchivedError` for an archived character.
 */
export const resolveAtlasMount: (characterId: string | null | undefined) => Promise<AtlasMount | null> = store.resolveMount;

/** Every record in the folder, archived included. */
export const readMountAtlas: (mount: AtlasMount) => Promise<AtlasRecord[]> = store.read;

/** Re-project the folder from an authoritative record list (sweeping only the files the scan owns). */
export const projectMountAtlas: (mount: AtlasMount, records: readonly AtlasRecord[], scan?: AtlasFolderScan) => Promise<ProjectionResult> =
  embedAfter(store.project);

/** Create a record in the folder; `guard` runs inside the write chain first. */
export const createAtlasInMount = embedAfter(store.create);

/** Create several records with one read and one projection; a refused record leaves the rest to land. */
export const createAtlasManyInMount = embedAfter(store.createMany);

/**
 * Patch several records with one read and one projection; the updated records
 * in patch order. A missing id is skipped, or with `requireAll` refuses the
 * batch before anything is written.
 */
export const updateAtlasManyInMount = embedAfter(store.updateMany);

/** Refuse now what an update of these records would be refused for; write nothing. */
export const guardAtlasRewritesInMount = store.guardRewrites;

/** Refuse now what a delete of these records would be refused for; write nothing. */
export const guardAtlasDeleteInMount = store.guardDelete;

/** Delete records from the folder. Returns the ids actually deleted. */
export function deleteAtlasInMount(
  mount: AtlasMount,
  ids: readonly string[],
  opts?: ItemDeleteOptions<AtlasRecord>,
): Promise<string[]> {
  return removeAtlas(mount, ids, opts);
}

const removeAtlas = embedAfter((mount: AtlasMount, ids: readonly string[], opts?: ItemDeleteOptions<AtlasRecord>) => store.delete(mount, ids, opts));

/** Every folder under the tier's `Atlas/`, with direct entry counts. */
export const listAtlasFoldersInMount: (mount: AtlasMount) => Promise<AtlasFolder[]> = store.listFolders;

/** Every folder path under the tier's `Atlas/`. */
export const listAtlasFolderPathsInMount = store.listFolderPaths;

/** Create a folder (normalised path); an existing one in any casing is answered. */
export const createAtlasFolderInMount = store.createFolder;

/** Rename a folder in place. */
export const renameAtlasFolderInMount = store.renameFolder;

/** Delete a folder, sending its entries and subfolders up to its parent. */
export const deleteAtlasFolderInMount = store.deleteFolder;
