/**
 * Where theme drafts live: `Themes/<id>/` at the root of Quilltap General.
 *
 * This is the one statement of that rule (its path half is `./folder.ts`, pure,
 * so the CLI can bundle it). The drafts module
 * (`lib/themes/drafts/`) builds its paths from it, and two chokepoints below
 * the document layer ask it a question about a path they are already
 * handling:
 *
 * - blob image normalisation (`lib/mount-index/normalize-blob-image.ts`)
 *   leaves an image under `Themes/` in General byte for byte (Spec D,
 *   decision 11), whoever writes it;
 * - the chunker (`reindexSingleFile`) and the embedding scheduler keep draft
 *   files out of the Commonplace Book's knowledge, since a theme's JSON and
 *   CSS are not knowledge.
 *
 * Kept light on purpose: the General store id is read lazily, so the
 * repository layer can import this module without a cycle.
 *
 * @module lib/themes/drafts/location
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/locator';
import { diskPathOf, linksIn } from '@/lib/mount-index/indexed-place';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { THEME_DRAFTS_FOLDER, isUnderThemeDraftsFolder } from './folder';

const logger = createServiceLogger('ThemeDraftLocation');

export { THEME_DRAFTS_FOLDER, isUnderThemeDraftsFolder };

/**
 * A draft id is a theme id: lowercase letters, digits and hyphens, starting
 * with a letter (the manifest's `id` rule, `lib/themes/engine/document.ts`).
 * Checked before an id is ever used in a path.
 */
export const THEME_DRAFT_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

/** True when `id` may name a draft folder. */
export function isValidDraftId(id: string): boolean {
  return id.length > 0 && id.length <= 64 && THEME_DRAFT_ID_PATTERN.test(id);
}

/** The General-relative folder of one draft, e.g. `Themes/my-theme`. */
export function draftFolderPath(id: string): string {
  if (!isValidDraftId(id)) throw new Error(`Not a valid theme draft id: ${JSON.stringify(id)}`);
  return `${THEME_DRAFTS_FOLDER}/${id}`;
}

/** A folder of Quilltap General that holds drafts, and the path the drafts module knows it by. */
export interface ThemeDraftPlace {
  /** Where the store's index files what is in it. */
  folder: string;
  /** `Themes`, or `Themes/<id>` for a draft whose own folder is a link. */
  standsFor: string;
}

const underFolder = (relativePath: string, folder: string): boolean =>
  foldStorePath(relativePath.replace(/\\/g, '/').replace(/^\/+/, '')).startsWith(`${foldStorePath(folder)}/`);

/**
 * The folders the drafts are filed in. In a folder-backed store `Themes`, or a
 * draft in it, can be a symbolic link, and the index files what is behind one
 * where it really is (#1145). The store's own folder is never one of them: a link
 * to it would make the whole store a draft.
 */
export async function themeDraftPlaces(mountPointId: string): Promise<ThemeDraftPlace[]> {
  const places: ThemeDraftPlace[] = [{ folder: THEME_DRAFTS_FOLDER, standsFor: THEME_DRAFTS_FOLDER }];
  const store = await getRepositories().docMountPoints.findById(mountPointId);
  if (!store?.basePath || store.mountType === 'database') return places;
  const addWhereItLeads = async (path: string) => {
    try {
      const folder = await diskPathOf(store, path);
      if (folder !== '' && !places.some((place) => foldStorePath(folder) === foldStorePath(place.folder))) {
        places.push({ folder, standsFor: path });
      }
    } catch (error) {
      logger.debug('A theme draft folder leads nowhere in its store', { mountPointId, path, error: getErrorMessage(error) });
    }
  };
  await addWhereItLeads(THEME_DRAFTS_FOLDER);
  for (const name of await linksIn(store, THEME_DRAFTS_FOLDER)) {
    if (isValidDraftId(name)) await addWhereItLeads(`${THEME_DRAFTS_FOLDER}/${name}`);
  }
  if (places.length > 1) logger.debug('Theme drafts are filed behind a link', { mountPointId, places });
  return places;
}

/**
 * True when `relativePath` in store `mountPointId` is part of a theme draft:
 * the store is Quilltap General and the path is under `Themes/`, or under the
 * folder a link there leads to ({@link themeDraftPlaces}).
 */
export async function isThemeDraftStorePath(mountPointId: string | null | undefined, relativePath: string): Promise<boolean> {
  return (await themeDraftPathTester(mountPointId))(relativePath);
}

/**
 * A test for many paths in one store: asks once whether the store is
 * Quilltap General and where its drafts are, then answers each path by the folder
 * rule alone. Outside General every path is answered `false` without being looked at.
 */
export async function themeDraftPathTester(
  mountPointId: string | null | undefined,
): Promise<(relativePath: string) => boolean> {
  if (!mountPointId) return () => false;
  const { getGeneralMountPointId } = await import('@/lib/instance-settings');
  const generalId = await getGeneralMountPointId();
  if (generalId === null || generalId !== mountPointId) return () => false;
  const linked = (await themeDraftPlaces(mountPointId)).slice(1);
  if (linked.length === 0) return isUnderThemeDraftsFolder;
  return (relativePath) => isUnderThemeDraftsFolder(relativePath) || linked.some(({ folder }) => underFolder(relativePath, folder));
}
