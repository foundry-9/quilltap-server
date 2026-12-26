/**
 * What the document-store routes (The Scriptorium) answer (API contract
 * §5.9): the operations the CLI calls or that three or more client call sites
 * call, where the body is `lib/schemas/` types plus fields the handler builds.
 * Each handler builds its body as the type named here, and each client reads
 * it as that type.
 *
 * Left untyped by the owner's ruling (2026-12-11), because the handler answers
 * a result type `lib/mount-index/` owns as it is: `POST ?action=semantic-search`
 * (`DocumentSearchResult`), the store actions `scan`, `write-file`,
 * `delete-file`, `move-file`, `copy-file`, `link-file`, `delete-folder`,
 * `move-folder`, `sync`, `reindex` and `embed` (the file-, folder-, scan-,
 * sync- and index-operation results), and `GET` and `DELETE
 * …/files/[...path]` (`readMountFile`'s envelope, `DeleteResult`).
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { DocMountFile } from '@/lib/schemas/mount-index.types';

/** `POST /api/v1/mount-points/[id]/folders`: the folder's normalised path in the store. */
export interface MountFolderCreatedResponse {
  path: string;
}

/** `PUT /api/v1/mount-points/[id]/files/[...path]`: what was written, and where. */
export interface MountFileWrittenResponse {
  mountPointId: string;
  /** The path actually written: a transcoded image's extension may change it. */
  relativePath: string;
  /** How the bytes were stored. */
  kind: 'document' | 'blob' | 'filesystem';
  fileType: DocMountFile['fileType'];
  /** Of the bytes as stored. */
  sha256: string;
  /**
   * True when the store re-encoded a picture, so `sha256` is not of the bytes
   * sent. `relativePath` can be the path asked for all the same: a large
   * lossless WebP keeps its name.
   */
  converted: boolean;
  sizeBytes: number;
  /** The MIME type as stored (after any transcode). */
  mimeType: string;
  /** Modification time, milliseconds since the epoch: send it back as `expected_mtime` to guard the next write. */
  mtime: number;
}
