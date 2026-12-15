/**
 * What never travels in a `.qtap` export.
 *
 * Stored files: nothing is excluded by category any more. Until refactor
 * 4.17 Phase 11 the `files` table also held the instance's own backups
 * (`BACKUP`) and character archive bundles (`ARCHIVE`), which an export left
 * home; a stored file is now a document-store link with meta, whose category
 * can be neither (`LinkMetaCategorySchema`), and an archive bundle is a file
 * on disk with a sidecar, which no export reads. So `listExportableLibraryFiles`
 * offers every live link with meta, and a link's folder (the user's own: a
 * project's `archives/` travels) is never asked.
 *
 * Document stores have one exclusion of their own:
 *
 * - **Theme drafts** — `Themes/` in Quilltap General (Calliope's Atelier,
 *   `lib/themes/drafts/location.ts`). A draft is a work in progress, and its
 *   finished form travels as a `.qtap-theme` bundle. Backups still carry
 *   drafts; only `.qtap` exports leave them out.
 */

import { THEME_DRAFTS_FOLDER, themeDraftPathTester } from '@/lib/themes/drafts/location';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';

/**
 * A test for the paths of one document store: true when the folder, document
 * or blob at that store-relative path is left out of an export (the `Themes`
 * folder itself included). Asks once per store; outside Quilltap General
 * nothing is excluded.
 */
export async function docStoreExportExclusion(
  mountPointId: string
): Promise<(relativePath: string) => boolean> {
  const isDraftPath = await themeDraftPathTester(mountPointId);
  // The tester answers by the folder rule alone once the store is General.
  if (!isDraftPath(`${THEME_DRAFTS_FOLDER}/probe`)) return () => false;
  const draftsRoot = foldStorePath(THEME_DRAFTS_FOLDER);
  return (relativePath: string) =>
    isDraftPath(relativePath) ||
    foldStorePath(relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')) === draftsRoot;
}
