/**
 * What the file routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. Each handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { FileCategory } from '@/lib/schemas/mount-index.types';

/**
 * A stored file as the Files routes answer it (`serializeStoredFile`, or
 * `serializeArchiveBundle` for an archive bundle's `bundle.json` sidecar):
 * named by its link id (a bundle by its id), with the URL its bytes are
 * served from.
 */
export interface StoredFileEntry {
  /** The link id: what the client sends back to name the file. An archive bundle's id (`characters.archiveFileId`). */
  id: string;
  /** The same as `id` (no `files` row describes a stored file from 4.18). */
  fileId: string;
  originalFilename: string;
  /** The same as `originalFilename`. */
  filename: string;
  /** `/api/v1/files/<id>`. */
  filepath: string;
  mimeType: string;
  /** Bytes on disk (an archive bundle's encrypted size). */
  size: number;
  /** The link meta's category, else inferred from the type; `ARCHIVE` for a bundle. */
  category: FileCategory;
  /** The caption. */
  description: string | null;
  /** The project whose own store holds the file; null elsewhere (and for a bundle). */
  projectId: string | null;
  /** The folder the file sits in, in its store (`/archives/` for a bundle). */
  folderPath: string;
  width: number | null;
  height: number | null;
  /** Always `ok` since 4.18; `orphaned` is kept in the type for older readers. */
  fileStatus: 'ok' | 'orphaned';
  createdAt: string;
  updatedAt: string;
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

/** One live link to the asked-for content (`GET /api/v1/files?action=find-by-sha256`, #659). */
export interface StoredContentMatch {
  linkId: string;
  mountPointId: string;
  /** The store's display name, or null when the store row is gone. */
  storeName: string | null;
  relativePath: string;
  fileName: string;
  sizeBytes: number;
  /** Quilltap filed it (the link has meta): it is listed in the Library's files and pickers. */
  filed: boolean;
  /** The meta's category when filed, else null. */
  category: string | null;
  createdAt: string;
}

/** `GET /api/v1/files?action=find-by-sha256`. */
export interface StoredContentMatchesResponse {
  sha256: string;
  matches: StoredContentMatch[];
}

/** `POST /api/v1/files?action=relink-from-backup`. */
export interface RelinkFromBackupResponse {
  data: RelinkFromBackupResult;
}
