/**
 * What the file routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. Each handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { FileEntry } from '@/lib/schemas/types';

/**
 * A stored file as the Files routes answer it (`serializeFileEntry`): named
 * by its link id, with its row id beside it and the URL its bytes are served
 * from.
 */
export interface StoredFileEntry {
  /** The link id: what the client sends back to name the file. */
  id: string;
  /** The `files` row id. */
  fileId: string;
  originalFilename: FileEntry['originalFilename'];
  /** The same as `originalFilename`. */
  filename: FileEntry['originalFilename'];
  /** `/api/v1/files/<link id>`. */
  filepath: string;
  mimeType: FileEntry['mimeType'];
  size: FileEntry['size'];
  category: FileEntry['category'];
  description: FileEntry['description'];
  projectId: FileEntry['projectId'];
  /** The folder the file sits in, read from its storage key when the row has none. */
  folderPath: string;
  width: FileEntry['width'];
  height: FileEntry['height'];
  fileStatus: NonNullable<FileEntry['fileStatus']>;
  createdAt: FileEntry['createdAt'];
  updatedAt: FileEntry['updatedAt'];
}

/** `POST /api/v1/files?action=upload`: 201 for a new file, 200 when a same-named file in the folder was overwritten. */
export interface FileUploadedResponse {
  data: StoredFileEntry;
}

/** `DELETE /api/v1/files/[id]`. */
export interface FileDeletedResponse {
  success: true;
}
