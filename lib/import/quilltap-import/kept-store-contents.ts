/**
 * What an import does to a document store whose contents it leaves alone: an
 * overwriting import when either copy is kept in a folder, or a Skip import
 * adding missing uploads to a store kept in a folder here.
 *
 * The contents of a store are replaced only when the file's store and the one
 * here are both kept in the database. A store kept in a folder is exported
 * without its documents, so its file has nothing to put in their place; and the
 * documents of a store that is a folder here are the files in that folder, which
 * an import does not write. Under Overwrite the settings are taken over and the
 * contents stay; under Skip any missing documents are left out with a warning.
 * The one thing such a file may still carry for the store is its uploads, whose
 * bytes the database keeps in either kind of store.
 *
 * @module import/quilltap-import/kept-store-contents
 */

import path from 'path';

import { logger } from '@/lib/logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { checkBasePathAvailability } from '@/lib/mount-index/base-path-availability';
import { assertNoUploadAlong, findUploadHoldingPath, indexedEntryPathAt } from '@/lib/mount-index/indexed-place';
import { isPathHeld } from '@/lib/mount-index/move-file-on-disk';
import { resolveFsEntry } from '@/lib/mount-index/resolve-fs-absolute';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import { getRepositories } from '@/lib/repositories/factory';

const moduleLogger = logger.child({ module: 'import:kept-store-contents' });

/** What the person is told of a store that took the file's settings and kept its contents. */
export function keptContentsWarning(name: string, bundledInDatabase: boolean): string {
  const why = bundledInDatabase
    ? 'the store here keeps them in a folder, which an import does not write to'
    : 'the file was made while the store kept them in a folder, and does not hold them';
  return `Document store "${name}": its settings were updated and its documents were left as they were, because ${why}. To bring in the file's store beside this one, import it again with "Import as duplicates".`;
}

/** How many of the uploads left out are named; a store that was a database can hold thousands of pictures. */
const NAMED_UPLOADS = 5;

/** What the person is told of the uploads in the file that would have replaced something else. */
export function keptUploadsWarning(name: string, uploadsLeft: readonly string[]): string {
  const named = uploadsLeft.slice(0, NAMED_UPLOADS).map((relativePath) => `"${relativePath}"`).join(', ');
  const more = uploadsLeft.length > NAMED_UPLOADS ? ` and ${uploadsLeft.length - NAMED_UPLOADS} more` : '';
  return `Document store "${name}": ${uploadsLeft.length} upload(s) in the file were left out, because the store already has something else at their place: ${named}${more}.`;
}

/** What the person is told when Skip leaves out documents missing from a store kept in a folder. */
export function skippedFolderDocumentsWarning(name: string, count: number): string {
  return `Document store "${name}": ${count} document(s) in the file were left out. The store here does not list them, and it keeps its documents in a folder, which an import does not write to. To bring in the file's store beside this one, import it again with "Import as duplicates".`;
}

/**
 * Whether an upload the file carries may be written at its path in a store that
 * keeps its contents: over an upload that is there, or where nothing is. A
 * document is never replaced, nor a file on disk, whose index entry would then
 * name the wrong bytes.
 *
 * A folder that cannot be reached (a store from another computer, an unplugged
 * drive) shows nothing, and the index is asked alone: it lists what the folder
 * held when it was last scanned, and an upload's bytes never go to the folder.
 *
 * The store is read again for each upload: it may have been converted, or
 * deleted, since its settings were written.
 *
 * @throws when the store cannot be read, is gone or is being converted
 */
export async function mayWriteKeptStoreUpload(mountPointId: string, relativePath: string): Promise<boolean> {
  return withStrictRepositoryFailures(async () => {
    const repos = getRepositories();
    const store = await guardStoreWriteById(mountPointId, 'write', { door: 'import.keptStoreUpload', relativePath });
    // Null only for a store the running job made, and an import runs in no job.
    if (!store) return false;

    const refuse = (heldBy: string): false => {
      moduleLogger.debug('An upload in the file was not written over what the store holds', { mountPointId, relativePath, heldBy });
      return false;
    };
    const indexed = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
    if (store.mountType === 'database') {
      return indexed && isTextDocumentFileType(indexed.fileType) ? refuse('document') : true;
    }

    if (!(await checkBasePathAvailability(store.basePath)).available) {
      moduleLogger.debug('The folder of a store cannot be reached; an upload goes by the index alone', { mountPointId, relativePath });
    } else if (await isPathHeld(await resolveFsEntry(store, relativePath))) {
      return refuse('file on disk');
    }
    if (indexed) return indexed.source === 'database' ? true : refuse('index entry of a file on disk');
    // Nothing is filed under the path as given. It may lead through a linked
    // folder, or be another spelling of an upload that is there.
    if (await findUploadHoldingPath(store, relativePath)) return refuse('upload under another path');
    if (!sameStorePath(await indexedEntryPathAt(store, relativePath), relativePath)) return refuse('linked folder');
    await assertNoUploadAlong(store, path.posix.dirname(relativePath));
    return true;
  });
}
