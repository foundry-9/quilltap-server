/**
 * The `mount-blob:` key a storage bridge answers beside the link it wrote.
 *
 * A blob in a database-backed document store has the key
 * `mount-blob:<mountPointId>:<blobId>`. Until refactor 4.17 Phase 11 a
 * `files` row recorded it as its storageKey, and `deleteMountBlob` deleted by
 * it; both are gone. The bridges still answer the key on their results
 * (`StoredBlob.storageKey`), as a description of where the bytes went, and
 * nothing records or reads it back. A retired row's key is parsed only by
 * `parseLegacyMountBlobKey` (`lib/files/legacy-file-row.ts`).
 *
 * @module file-storage/mount-blob-key
 */

const STORAGE_KEY_PREFIX = 'mount-blob:';

/** The key for a blob in a store: `mount-blob:<mountPointId>:<blobId>`. */
export function buildMountBlobStorageKey(mountPointId: string, blobId: string): string {
  return `${STORAGE_KEY_PREFIX}${mountPointId}:${blobId}`;
}
