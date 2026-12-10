/**
 * The request-body fields that name a stored file (refactor 4.17 file identity
 * spec §5.2, Phase 5). A stored file's id is its document-store link id, so a
 * body names one by `linkId` (or `linkIds`). The fields that carried a stored
 * file's id before 4.17 (`fileId`, `fileIds`) are refused with a 400 that
 * names them, never read: a `files.id` is not a stored reference any more.
 *
 * Whether a `linkId` names a link that exists is the route's question
 * (`assertLinkId`, `lib/files/stored-file-ref.ts`), not the schema's.
 * Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** A stored file's link id (`doc_mount_file_links.id`), required. */
export const linkIdField = () => z.string().min(1, 'linkId is required');

/** The message a refused `fileId` answers with. */
export const REFUSED_FILE_ID_MESSAGE = "fileId is no longer accepted: send linkId, the stored file's link id";

/** The message a refused `fileIds` answers with. */
export const REFUSED_FILE_IDS_MESSAGE = "fileIds is no longer accepted: send linkIds, the stored files' link ids";

/** `fileId` in a body: refused whatever its value. Spread into a body schema's shape. */
export const refusedFileIdField = {
  fileId: z.never({ error: REFUSED_FILE_ID_MESSAGE }).optional(),
};

/** `fileIds` in a body: refused whatever its value. Spread into a body schema's shape. */
export const refusedFileIdsField = {
  fileIds: z.never({ error: REFUSED_FILE_IDS_MESSAGE }).optional(),
};
