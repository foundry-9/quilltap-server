/**
 * How a route answers `deleteStoredFile` (`lib/files/delete-stored-file.ts`),
 * the one door every stored-file delete goes through: the `400` with
 * `FILE_HAS_ASSOCIATIONS` that names what still uses a file. The client shows
 * the list and asks again with `dissociate=true`, which each route reads
 * itself (so the registry's query check sees it).
 *
 * @module lib/api/stored-file-delete
 */

import { badRequest, type ApiResponse } from '@/lib/api/responses';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { DatabaseStoreError } from '@/lib/mount-index/database-store';
import type { FileAssociation } from '@/lib/files/get-file-associations';

/** The code a delete refused for its associations carries in `details`. */
export const FILE_HAS_ASSOCIATIONS = 'FILE_HAS_ASSOCIATIONS';

/**
 * The answer to a delete refused because the file is in use. A route that
 * deletes a file as a chat's own passes `filedForChats`, the live chats the file
 * was uploaded to or made in: with none, the original is kept somewhere else,
 * and the client says so before it asks again.
 */
export function fileInUseResponse(associations: FileAssociation, filedForChats?: readonly string[]) {
  return badRequest('File is linked to other items', {
    code: FILE_HAS_ASSOCIATIONS,
    associations,
    ...(filedForChats && { filedForChats }),
  });
}

/**
 * The answer to a delete or an upload the file's store refused (disabled, being
 * converted, a file that cannot be replaced so): `fileOpFailure`'s 409 that
 * names the store. Null for any other error, which the route answers as its own
 * fault.
 */
export function storeRefusalResponse(error: unknown, label: string, ctx: Record<string, unknown>): ApiResponse | null {
  if (error instanceof FileOpError || error instanceof DatabaseStoreError) {
    return fileOpFailure(error, label, ctx);
  }
  return null;
}
