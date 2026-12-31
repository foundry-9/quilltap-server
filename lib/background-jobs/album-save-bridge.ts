/**
 * Album Save Bridge
 *
 * `saveImageToAlbum` for a caller that may be running in the job child: a
 * character's `keep_image` in an autonomous room's turn (#1072). The save
 * cannot run there. A buffered write returns no link, the duplicate check does
 * not see the job's own pending saves, and the album's lock and path claims
 * are per process, so they do not cover a save the parent makes meanwhile. In
 * the child the whole save therefore goes to the parent over host-RPC, as
 * `doc_write_blob`'s does. It commits at once, outside the job's buffered batch.
 *
 * So the save runs before any delete the job buffered earlier: the parent still
 * finds a copy the character has just deleted, or moved out of the album. The
 * child sends the ids of those links along, and the duplicate check skips them
 * (#1100).
 *
 * An error crosses the channel as its message alone, so the parent answers an
 * expected refusal as data and the child throws it again as the
 * `SaveImageToAlbumError` it was. A store that takes no write right now is such
 * a refusal, and is the `FileOpError` it was.
 *
 * It lives here and not beside the save because `lib/photos` is a domain
 * directory, and a domain never imports the job machinery.
 *
 * @module background-jobs/album-save-bridge
 */

import { logger } from '@/lib/logger';
import {
  saveImageToAlbum,
  SaveImageToAlbumError,
  type SaveImageErrorCode,
  type SaveImageToAlbumInput,
  type SaveImageToAlbumOutput,
} from '@/lib/photos/save-image-to-album';
import { FileOpError, type FileOpErrorCode } from '@/lib/mount-index/file-op-error';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { isJobChild } from '@/lib/process/runtime';

const log = logger.child({ module: 'jobs:album-save-bridge' });

export type SaveImageToAlbumAnswer =
  | { ok: true; saved: SaveImageToAlbumOutput }
  | {
      ok: false;
      code: SaveImageErrorCode;
      message: string;
      existingRelativePath?: string;
      existingCreatedAt?: string;
    }
  /** The album's store refused the write. */
  | { ok: false; storeCode: FileOpErrorCode; message: string };

/**
 * The links (in an album or not) that will not be in this store's album once the
 * running job commits, though their rows say so until then: the ones it deleted,
 * and the ones it moved to a path outside `photos/` or to another store. Always
 * empty in the parent, where the change has already happened.
 */
export async function linksLeavingAlbum(mountPointId: string): Promise<string[]> {
  if (!isJobChild()) return [];
  const { pendingLinkDeletes, pendingLinkMoves } = await import('./child/child-repositories-proxy');
  const movedOut = pendingLinkMoves()
    .filter((move) => move.mountPointId !== mountPointId || !isPhotosRelativePath(move.relativePath))
    .map((move) => move.linkId);
  return [...pendingLinkDeletes(), ...movedOut];
}

/** Save a picture to an album from either process. Throws what `saveImageToAlbum` throws. */
export async function saveImageToAlbumInParent(input: SaveImageToAlbumInput): Promise<SaveImageToAlbumOutput> {
  if (!isJobChild()) return saveImageToAlbum(input);

  const leaving = await linksLeavingAlbum(input.mountPointId);
  const request: SaveImageToAlbumInput =
    leaving.length > 0 ? { ...input, leavingLinkIds: leaving } : input;
  log.debug('Routing an album save to the parent', {
    mountPointId: input.mountPointId,
    fileId: input.fileId,
    chatId: input.chatId ?? null,
    leaving: leaving.length,
  });
  const { callHost } = await import('./child/host-rpc-client');
  const answer = await callHost<SaveImageToAlbumAnswer>('saveImageToAlbum', request);
  if (answer.ok) return answer.saved;

  const byStore = 'storeCode' in answer;
  log.debug('The parent refused an album save', {
    mountPointId: input.mountPointId,
    fileId: input.fileId,
    byStore,
    code: byStore ? answer.storeCode : answer.code,
  });
  if (byStore) throw new FileOpError(answer.message, answer.storeCode);
  throw new SaveImageToAlbumError(answer.code, answer.message, {
    existingRelativePath: answer.existingRelativePath,
    existingCreatedAt: answer.existingCreatedAt,
  });
}

/** The parent's half of {@link saveImageToAlbumInParent}. An unexpected error is thrown. */
export async function saveImageToAlbumOnHost(input: SaveImageToAlbumInput): Promise<SaveImageToAlbumAnswer> {
  try {
    return { ok: true, saved: await saveImageToAlbum(input) };
  } catch (err) {
    if (err instanceof FileOpError) return { ok: false, storeCode: err.code, message: err.message };
    if (!(err instanceof SaveImageToAlbumError)) throw err;
    return {
      ok: false,
      code: err.code,
      message: err.message,
      existingRelativePath: err.existingRelativePath,
      existingCreatedAt: err.existingCreatedAt,
    };
  }
}
