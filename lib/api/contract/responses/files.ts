/**
 * What the file routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. Each handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { FileEntry } from '@/lib/schemas/types';

/**
 * A stored file as the Files routes answer it (`serializeStoredFile`, or
 * `serializeFileEntry` for an archive bundle's row): named by its link id,
 * with the URL its bytes are served from.
 */
export interface StoredFileEntry {
  /** The link id: what the client sends back to name the file. */
  id: string;
  /** The link id too (no `files` row describes a stored file from 4.18); an archive bundle's row id. */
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

/** One reference id the relink points at a surviving link. */
export interface RelinkFromBackupMatch {
  /** The id the references held: a `files.id` the live instance no longer has. */
  fileId: string;
  /** The link they now name. */
  linkId: string;
  /** Where that link sits in its store. */
  relativePath: string;
}

/** What `POST /api/v1/files?action=relink-from-backup` planned and did (`relinkFromBackup`). */
export interface RelinkFromBackupResult {
  /** The backup's file name. */
  backup: string;
  /** True when nothing was written. */
  dryRun: boolean;
  /** `files` rows in the backup that recorded a content hash. */
  backupRows: number;
  /** Of those, rows that are no `files` row, link or alias in the live instance. */
  goneRows: number;
  /** Of those, ids a main-database reference still names. */
  referenced: number;
  /** Referenced ids whose content a link holds. */
  matched: number;
  /** Referenced ids whose content no link holds: left alone. */
  unmatched: number;
  /** The matches, the first 500. */
  matches: RelinkFromBackupMatch[];
  /** The unmatched ids, the first 500. */
  unmatchedIds: string[];
  /** Aliases recorded (0 on a dry run). */
  aliasesWritten: number;
  /** Main-database rows rewritten (0 on a dry run). */
  referencesRewritten: number;
  /** Per main-database holder (empty on a dry run). */
  holders: Array<{ holder: string; scanned: number; rewritten: number }>;
  /** Project backgrounds and item pictures re-addressed; null on a dry run or when that step failed. */
  storeHeld: {
    projectsUpdated: number;
    itemsUpdated: number;
    archivedVaultsSkipped: number;
    folderStoresSkipped: number;
    errors: number;
  } | null;
}

/** `POST /api/v1/files?action=relink-from-backup`. */
export interface RelinkFromBackupResponse {
  data: RelinkFromBackupResult;
}
