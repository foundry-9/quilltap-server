/**
 * File Storage Manager Singleton
 *
 * The door for the bytes behind a `files` row. A row's `storageKey` is one of
 * two kinds:
 *
 *   mount-blob:{mountPointId}:{blobId}   — bytes in a document store (every
 *                                          upload since the store cutover)
 *   {anything else}                      — a path under the instance's
 *                                          `files/` directory (thumbnails,
 *                                          archive bundles, legacy uploads)
 *
 * `uploadFile` writes only into a project's document store; a project-less
 * upload goes through one of the dedicated bridges beside this module. The
 * `*Raw` methods read and write the `files/` directory at an explicit key,
 * for derived data such as `_thumbnails/{fileId}_{size}.webp`.
 *
 * @module file-storage/manager
 */

import { LocalFileStorageBackend } from './backends/local';
import type { FileEntry } from '@/lib/schemas/file.types';
import type { LinkMetaWrite } from '@/lib/schemas/mount-index.types';
import { createLogger } from '@/lib/logging/create-logger';
import { FileContentMissingError } from './errors';
import { getFilesDir } from '@/lib/paths';
import { writeProjectFileToMountStore } from './project-store-bridge';
import { linkMetaWriteOf } from './link-meta-write';
import { isMountBlobStorageKey } from './mount-blob-key';
import { getErrorMessage } from '@/lib/error-utils';
import { readMountBlob, mountBlobExists, deleteMountBlob } from './store-blob';
import { isJobChild } from '@/lib/process/runtime';

const logger = createLogger('file-storage:manager');

// ============================================================================
// TYPES
// ============================================================================

/**
 * Parameters for uploadRaw — writes content at an explicit storage key.
 */
interface UploadRawParams {
  /** Explicit storage key to write to */
  storageKey: string;

  /** File content */
  content: Buffer;

  /** MIME type (recorded by the caller on its `files` row, not on disk) */
  contentType: string;
}

/**
 * Parameters for the uploadFile method
 */
interface UploadFileParams extends LinkMetaWrite {
  /** Original filename */
  filename: string;

  /** File content */
  content: Buffer;

  /** MIME type */
  contentType: string;

  /** The project whose document store receives the file */
  projectId?: string | null;

  /** Optional folder path within the project's store */
  folderPath?: string;

  /** The link's caption, when the caller has one */
  description?: string;
}

/**
 * Result of file upload operation
 */
interface UploadResult {
  /** Storage key where file was stored */
  storageKey: string;
  /**
   * MIME type of the bytes actually persisted. May differ from the caller's
   * input `contentType` when the storage bridge transcoded the bytes (e.g.
   * `transcodeToWebP` re-encodes bitmaps to `image/webp`). Callers creating a
   * `files` row must record this rather than the input mimeType, otherwise
   * downstream readers (vision providers, HTTP Content-Type) will lie about
   * what's on disk.
   */
  storedMimeType: string;
  /** Length in bytes of the bytes actually persisted (post-transcode). */
  sizeBytes: number;
  /**
   * SHA-256 of the bytes actually persisted. Callers that dedupe by input
   * hash should keep using their own pre-upload digest; this value reflects
   * the stored bytes, which may have been transcoded.
   */
  sha256: string;
  /**
   * The document-store link the write created. A caller creating a `files`
   * row records it as `mountLinkId`, so deleting the row deletes this path
   * and no other holder of the same bytes (#401).
   */
  linkId: string;
}

// ============================================================================
// FILE STORAGE MANAGER
// ============================================================================

class FileStorageManager {
  /** The `files/` directory backend */
  private backend: LocalFileStorageBackend | null = null;

  /**
   * Initialize the file storage manager
   *
   * Creates the local file storage backend using the configured files directory.
   *
   * @throws {Error} If initialization fails
   */
  async initialize(): Promise<void> {
    try {
      const basePath = getFilesDir();

      const backend = new LocalFileStorageBackend({ basePath });

      // Test connection and ensure directory exists
      const testResult = await backend.testConnection();
      if (!testResult.success) {
        logger.warn('Local backend connection test failed', {
          basePath,
          message: testResult.message,
        });
      }

      this.backend = backend;

      logger.info('File storage manager initialized', {
        basePath,
      });
    } catch (error) {
      const errorMsg =
        getErrorMessage(error, 'Unknown initialization error');

      logger.error('Failed to initialize file storage manager', {
        error: errorMsg,
      });

      throw new Error(`Failed to initialize file storage manager: ${errorMsg}`);
    }
  }

  /**
   * Check if the manager has been initialized
   *
   * @returns True if initialized, false otherwise
   */
  isInitialized(): boolean {
    return this.backend !== null;
  }

  /**
   * Get the backend instance, initializing on first use
   */
  private async getBackend(): Promise<LocalFileStorageBackend> {
    if (!this.backend) {
      await this.initialize();
    }

    if (!this.backend) {
      throw new Error('File storage backend not available. Initialize the manager first.');
    }

    return this.backend;
  }

  // ========================================================================
  // FILE OPERATIONS
  // ========================================================================

  /**
   * Upload a file into its project's document store
   *
   * A name already taken in the target folder gets a ` (2)`, ` (3)`, … suffix.
   *
   * @param params - Upload parameters
   * @returns Upload result with storage key
   * @throws {Error} If upload fails
   */
  async uploadFile(params: UploadFileParams): Promise<UploadResult> {
    // When invoked inside the background-job child process, route through
    // host-rpc. The child's readonly DB connection cannot perform the
    // composite write (`docMountBlobs.create` + `docMountFiles.create`
    // + `docMountPoints.refreshStats`) that `writeProjectFileToMountStore`
    // issues, and the buffered-write proxy can't model the server-computed
    // return values those calls produce. The host runs the upload immediately
    // against its RW connection and returns the real storage key.
    if (isJobChild()) {
      const { callHost } = await import(
        '@/lib/background-jobs/child/host-rpc-client'
      );
      return callHost<UploadResult>('uploadFile', params);
    }
    const {
      filename,
      content,
      contentType,
      projectId,
      folderPath,
    } = params;
    try {
      // Strict mode: every call must resolve to a document store. Project-bound
      // writes go through the project bridge; project-less writes are not this
      // method's responsibility — those callers must use one of the dedicated
      // bridges (user-uploads-bridge, lantern-store-bridge, character-vault-
      // bridge) instead. No bytes leak into _general/ on disk.
      if (!projectId) {
        throw new Error(
          `FileStorageManager.uploadFile requires projectId. Project-less uploads must route through a dedicated bridge (writeUserUploadToMountStore, writeLanternBackgroundToMountStore, or writeCharacterAvatarToVault). Filename: ${filename}`,
        );
      }

      // The bridge decides which store is the project's and refuses, naming
      // the store, when it cannot take the upload (#425).
      const result = await writeProjectFileToMountStore({
        projectId,
        filename,
        content,
        contentType,
        folderPath,
        ...(params.description ? { description: params.description } : {}),
        // The link's meta crosses with the bytes (over host-RPC in the job
        // child) and is written in the parent with the link.
        ...linkMetaWriteOf(params),
      });
      logger.info('File uploaded to project document store', {
        filename,
        projectId,
        mountPointId: result.mountPointId,
        blobId: result.blobId,
        relativePath: result.relativePath,
        size: result.sizeBytes,
        storedMimeType: result.storedMimeType,
      });
      return {
        storageKey: result.storageKey,
        storedMimeType: result.storedMimeType,
        sizeBytes: result.sizeBytes,
        sha256: result.sha256,
        linkId: result.linkId,
      };
    } catch (error) {
      const errorMsg =
        getErrorMessage(error, 'Unknown upload error');

      logger.error('File upload failed', {
        filename,
        error: errorMsg,
      });

      throw new Error(`Failed to upload file '${filename}': ${errorMsg}`);
    }
  }

  /**
   * Download a file from storage
   *
   * @param file - The file entry containing storage information
   * @returns File content as Buffer
   * @throws {Error} If download fails
   */
  async downloadFile(file: FileEntry): Promise<Buffer> {
    const storageKey = file.storageKey;
    try {
      if (!storageKey) {
        throw new Error('File has no storage key. Cannot download.');
      }

      if (isMountBlobStorageKey(storageKey)) {
        const bytes = await readMountBlob(storageKey);
        if (!bytes) {
          throw new FileContentMissingError(
            storageKey,
            `Mount-blob not found for storageKey: ${storageKey}`
          );
        }
        return bytes;
      }

      const backend = await this.getBackend();
      const content = await backend.download(storageKey);

      return content;
    } catch (error) {
      const errorMsg =
        getErrorMessage(error, 'Unknown download error');

      // A row that outlived its bytes is a "gone" condition, not a fault:
      // pass the typed error through un-wrapped so the HTTP layer can answer
      // 404, and log it as a warning rather than crying error on every render
      // of a dangling avatar.
      if (error instanceof FileContentMissingError) {
        logger.warn('File content is missing; the row outlived its bytes', {
          fileId: file.id,
          storageKey: error.storageKey,
        });
        throw error;
      }

      logger.error('File download failed', {
        fileId: file.id,
        error: errorMsg,
      });

      throw new Error(
        `Failed to download file '${file.originalFilename}': ${errorMsg}`
      );
    }
  }

  /**
   * Delete a file from storage
   *
   * @param file - The file entry containing storage information
   * @throws {Error} If deletion fails
   */
  async deleteFile(file: FileEntry): Promise<void> {
    const storageKey = file.storageKey;
    try {
      if (!storageKey) {
        logger.warn('File has no storage key. Skipping deletion.', {
          fileId: file.id,
        });
        return;
      }

      if (isMountBlobStorageKey(storageKey)) {
        await deleteMountBlob(storageKey, file);
        logger.info('Mount-blob deleted successfully', {
          fileId: file.id,
          storageKey,
        });
        return;
      }

      const backend = await this.getBackend();
      await backend.delete(storageKey);

      logger.info('File deleted successfully', {
        fileId: file.id,
      });
    } catch (error) {
      const errorMsg =
        getErrorMessage(error, 'Unknown deletion error');

      logger.error('File deletion failed', {
        fileId: file.id,
        error: errorMsg,
      });

      throw new Error(
        `Failed to delete file '${file.originalFilename}': ${errorMsg}`
      );
    }
  }

  /**
   * Upload content at an explicit storage key
   *
   * Unlike uploadFile(), this writes under the `files/` directory at the key
   * it is given. Used for derived data (e.g. thumbnails) at a predictable,
   * canonical key.
   *
   * @param params - Upload parameters with explicit key
   * @throws {Error} If upload fails
   */
  async uploadRaw(params: UploadRawParams): Promise<void> {
    const { storageKey, content } = params;
    try {
      const backend = await this.getBackend();
      await backend.upload(storageKey, content);
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'Unknown upload error');

      logger.error('Raw upload failed', {
        storageKey,
        error: errorMsg,
      });

      throw new Error(`Failed to upload raw content at '${storageKey}': ${errorMsg}`);
    }
  }

  /**
   * Read content at an explicit storage key, or null when nothing is there.
   *
   * Counterpart to uploadRaw() for derived data read back by key (a cached
   * thumbnail). A failed read is logged and answered as null: derived data
   * is regenerated, never relied on.
   *
   * @param storageKey - The explicit key to read
   */
  async readRaw(storageKey: string): Promise<Buffer | null> {
    try {
      const backend = await this.getBackend();
      if (!(await backend.exists(storageKey))) return null;
      return await backend.download(storageKey);
    } catch (error) {
      logger.warn('Raw read failed; treating as absent', {
        storageKey,
        error: getErrorMessage(error),
      });
      return null;
    }
  }

  /**
   * List every storage key under a prefix (recursively).
   *
   * Counterpart to uploadRaw()/deleteRaw() for derived-data housekeeping — e.g.
   * enumerating `_thumbnails/` to reap entries whose source file is gone. A
   * missing prefix directory yields an empty list rather than throwing.
   *
   * @param prefix - Key prefix to match (e.g. `_thumbnails`)
   * @param maxKeys - Optional cap on the number of keys returned
   * @returns Matching storage keys
   * @throws {Error} If listing fails
   */
  async listRaw(prefix: string, maxKeys?: number): Promise<string[]> {
    try {
      const backend = await this.getBackend();
      return await backend.list(prefix, maxKeys);
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'Unknown listing error');

      logger.error('Raw list failed', {
        prefix,
        error: errorMsg,
      });

      throw new Error(`Failed to list raw content under '${prefix}': ${errorMsg}`);
    }
  }

  /**
   * Delete content at an explicit storage key
   *
   * Counterpart to uploadRaw() — deletes data at a known key.
   *
   * @param storageKey - The explicit key to delete
   * @throws {Error} If deletion fails
   */
  async deleteRaw(storageKey: string): Promise<void> {
    try {
      const backend = await this.getBackend();
      await backend.delete(storageKey);
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'Unknown deletion error');

      logger.error('Raw delete failed', {
        storageKey,
        error: errorMsg,
      });

      throw new Error(`Failed to delete raw content at '${storageKey}': ${errorMsg}`);
    }
  }

  /**
   * Check if a file exists in storage
   *
   * @param file - The file entry
   * @returns True if file exists, false otherwise
   * @throws {Error} If check fails
   */
  async fileExists(file: FileEntry): Promise<boolean> {
    const storageKey = file.storageKey;
    try {
      if (!storageKey) {
        logger.warn('File has no storage key. Assuming does not exist.', {
          fileId: file.id,
        });
        return false;
      }

      if (isMountBlobStorageKey(storageKey)) {
        return await mountBlobExists(storageKey);
      }

      const backend = await this.getBackend();
      const exists = await backend.exists(storageKey);
      return exists;
    } catch (error) {
      const errorMsg =
        getErrorMessage(error, 'Unknown existence check error');

      logger.error('Failed to check if file exists', {
        fileId: file.id,
        error: errorMsg,
      });

      throw new Error(`Failed to check if file exists: ${errorMsg}`);
    }
  }
}

// ============================================================================
// SINGLETON EXPORT
// ============================================================================

/**
 * Global file storage manager singleton instance
 *
 * Use this instance for all file storage operations in the application.
 *
 * @example
 * ```ts
 * import { fileStorageManager } from '@/lib/file-storage/manager';
 *
 * // Initialize on app startup
 * await fileStorageManager.initialize();
 *
 * // Upload a file
 * const result = await fileStorageManager.uploadFile({
 *   filename: 'document.pdf',
 *   content: fileBuffer,
 *   contentType: 'application/pdf',
 *   projectId: 'project-789',
 * });
 *
 * // Download a file
 * const content = await fileStorageManager.downloadFile(fileEntry);
 *
 * // Delete a file
 * await fileStorageManager.deleteFile(fileEntry);
 * ```
 */
export const fileStorageManager = new FileStorageManager();
