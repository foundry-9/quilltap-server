/**
 * Files Repository
 *
 * Backend-agnostic repository for FileEntry entities.
 * Works with SQLite through the database abstraction layer.
 */

import { logger } from '@/lib/logger';
import { FileEntry, FileEntrySchema, FileCategory } from '@/lib/schemas/types';
import { TaggableBaseRepository } from './base.repository';
import { TypedQueryFilter } from '../interfaces';
import { UNCENSORED_GENERATION_MODERATIONS } from '@/lib/schemas/file.types';

/** Hashes per `IN (...)` read. */
const SHA_CHUNK = 400;

/**
 * Files Repository
 * Manages file metadata storage and retrieval with support for tagging, linking, and S3 references.
 */
export class FilesRepository extends TaggableBaseRepository<FileEntry> {
  constructor() {
    super('files', FileEntrySchema);
  }

  /**
   * Find files by SHA256 content hash (for deduplication)
   */
  async findBySha256(sha256: string): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({ sha256 });
        return files;
      },
      'Error finding files by SHA256',
      { sha256 }
    );
  }

  /**
   * Generated files among these content hashes whose `generationModeration`
   * says an uncensored profile drew them. Backs `findUncensoredImages`
   * (`lib/photos/uncensored-images.ts`), which owns the question; this is
   * only the read. Chunked to stay under SQLite's bound-parameter limit.
   */
  async findUncensoredBySha256s(sha256s: readonly string[]): Promise<FileEntry[]> {
    const unique = Array.from(new Set(sha256s.filter(Boolean)));
    if (unique.length === 0) return [];
    return this.safeQuery(
      async () => {
        const out: FileEntry[] = [];
        for (let i = 0; i < unique.length; i += SHA_CHUNK) {
          const chunk = unique.slice(i, i + SHA_CHUNK);
          const rows = await this.findByFilter({
            sha256: { $in: chunk },
            generationModeration: { $in: [...UNCENSORED_GENERATION_MODERATIONS] },
          } as TypedQueryFilter<FileEntry>);
          out.push(...rows);
        }
        return out;
      },
      'Error finding uncensored files by SHA256',
      { count: unique.length }
    );
  }

  /**
   * Find files by avatar configuration cache key.
   *
   * Backs `lookupCachedAvatar` (`lib/image-gen/avatar-cache.ts`), which owns the
   * key format and the hit/miss policy — this is only the indexed read.
   */
  async findByGenerationKey(generationKey: string): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({ generationKey } as TypedQueryFilter<FileEntry>);
        return files;
      },
      'Error finding files by generation key',
      { generationKey }
    );
  }

  /**
   * Every generated picture that is not an avatar-cache roll: `source =
   * 'GENERATED'`, `category = 'IMAGE'`, no `generationKey`. Story backdrops,
   * image-tool pictures and dialog pictures; the caller classifies them
   * (`isStoryBackgroundFile`). Backs the dynamic backgrounds' home pool.
   */
  async findGeneratedImages(): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({
          source: 'GENERATED',
          category: 'IMAGE',
          generationKey: null,
        } as TypedQueryFilter<FileEntry>);
        return files;
      },
      'Error finding generated images',
      {}
    );
  }

  /**
   * Find files by category
   */
  async findByCategory(category: FileCategory): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({ category });
        return files;
      },
      'Error finding files by category',
      { category }
    );
  }

  /**
   * Find files linked to a specific entity
   */
  async findByLinkedTo(entityId: string): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({ linkedTo: { $in: [entityId] } });
        return files;
      },
      'Error finding files linked to entity',
      { entityId }
    );
  }

  /**
   * Find files linked to any of the given entities, in one query per chunk
   * of ids rather than one per entity.
   */
  async findByLinkedToAny(entityIds: readonly string[]): Promise<FileEntry[]> {
    if (entityIds.length === 0) return [];
    return this.safeQuery(
      async () => {
        const CHUNK = 500;
        const seen = new Set<string>();
        const out: FileEntry[] = [];
        for (let i = 0; i < entityIds.length; i += CHUNK) {
          const chunk = entityIds.slice(i, i + CHUNK);
          const files = await this.findByFilter({ linkedTo: { $in: [...chunk] } });
          for (const file of files) {
            if (seen.has(file.id)) continue;
            seen.add(file.id);
            out.push(file);
          }
        }
        return out;
      },
      'Error finding files linked to entities',
      { entityCount: entityIds.length }
    );
  }

  /**
   * The row that records this document-store link as its own
   * (`mountLinkId`). Every writer since 4.17's Phase 3 records it, and binds
   * the link id rather than the row id, so a reference holding a link id
   * finds the row's metadata (category, generation record, tags, `linkedTo`)
   * here. Null for a link no row records (an album keep, a Console
   * attachment). When two rows record one link (a copy repointed onto it),
   * the newest wins.
   */
  async findByMountLinkId(linkId: string): Promise<FileEntry | null> {
    return this.safeQuery(
      async () => {
        const rows = await this.findByFilter({ mountLinkId: linkId });
        if (rows.length === 0) return null;
        const newest = [...rows].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
        logger.debug('Found file row by its recorded link', { linkId, fileId: newest.id, rows: rows.length });
        return newest;
      },
      'Error finding file by mount link id',
      { linkId }
    );
  }

  /**
   * The row a stored reference names, whichever id it holds: the row itself
   * for a `files.id`, the row that records the link for a link id
   * ({@link findByMountLinkId}). Used while references move from row ids to
   * link ids (refactor 4.17, Step A) by the readers that still want the row's
   * metadata; the bytes are `resolveStoredFile`'s (`lib/files/stored-file-ref.ts`).
   */
  async findByIdOrMountLinkId(id: string): Promise<FileEntry | null> {
    return this.safeQuery(
      async () => (await this.findById(id)) ?? (await this.findByMountLinkId(id)),
      'Error finding file by id or mount link id',
      { id }
    );
  }

  /**
   * The rows a batch of stored references name ({@link findByIdOrMountLinkId}
   * for many ids): rows whose id is listed, and rows that record a listed
   * link. Each row once.
   */
  async findByIdsOrMountLinkIds(ids: readonly string[]): Promise<FileEntry[]> {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (unique.length === 0) return [];
    return this.safeQuery(
      async () => {
        const byId = await this.findByIds(unique);
        const seen = new Set(byId.map(f => f.id));
        const out = [...byId];
        for (let i = 0; i < unique.length; i += SHA_CHUNK) {
          const chunk = unique.slice(i, i + SHA_CHUNK);
          const rows = await this.findByFilter({ mountLinkId: { $in: chunk } } as TypedQueryFilter<FileEntry>);
          for (const row of rows) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            out.push(row);
          }
        }
        logger.debug('Found file rows by id or recorded link', { requested: unique.length, found: out.length });
        return out;
      },
      'Error finding files by ids or mount link ids',
      { count: unique.length }
    );
  }

  /**
   * Add entity to linkedTo array. `fileId` may be the row's id or the link id
   * a writer bound in its place ({@link findByIdOrMountLinkId}).
   */
  async addLink(fileId: string, entityId: string): Promise<FileEntry | null> {
    return this.safeQuery(
      async () => {
        const file = await this.findByIdOrMountLinkId(fileId);
        if (!file) {
          logger.warn('File not found for adding link', { fileId });
          return null;
        }

        if (!file.linkedTo.includes(entityId)) {
          file.linkedTo.push(entityId);
          return await this.update(file.id, { linkedTo: file.linkedTo });
        }
        return file;
      },
      'Error adding link to file',
      { fileId, entityId }
    );
  }

  /**
   * Add a tag. `entityId` may be the row's id or the link id a writer bound
   * in its place ({@link findByIdOrMountLinkId}).
   */
  async addTag(entityId: string, tagId: string): Promise<FileEntry | null> {
    const row = await this.findByIdOrMountLinkId(entityId);
    if (!row) {
      logger.warn('File not found for tag addition', { fileId: entityId, tagId });
      return null;
    }
    return super.addTag(row.id, tagId);
  }

  /**
   * Remove a tag. `entityId` may be the row's id or the link id a writer
   * bound in its place ({@link findByIdOrMountLinkId}).
   */
  async removeTag(entityId: string, tagId: string): Promise<FileEntry | null> {
    const row = await this.findByIdOrMountLinkId(entityId);
    if (!row) {
      logger.warn('File not found for tag removal', { fileId: entityId, tagId });
      return null;
    }
    return super.removeTag(row.id, tagId);
  }

  // =========================================================================
  // FOLDER QUERY METHODS
  // =========================================================================

  /**
   * Find files by project ID
   * @param projectId - The project ID
   */
  async findByProjectId(projectId: string): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({ projectId });
        return files;
      },
      'Error finding files by project ID',
      { projectId }
    );
  }

  /**
   * Find files by original filename within a project
   * Used for duplicate detection when uploading files
   * @param projectId - The project ID
   * @param filename - The original filename to search for
   */
  async findByFilenameInProject(
    projectId: string,
    filename: string
  ): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const files = await this.findByFilter({
          projectId,
          originalFilename: filename,
        });
        return files;
      },
      'Error finding files by filename in project',
      { projectId, filename }
    );
  }

  /**
   * Find files by exact filename within a scope (projectId + folderPath)
   * Used for detecting duplicate filenames before creating/overwriting files
   * @param projectId - The project ID (null for general files)
   * @param folderPath - The folder path to search in
   * @param filename - The original filename to match
   */
  async findByFilenameInScope(
    projectId: string | null,
    folderPath: string,
    filename: string
  ): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        const query: Record<string, unknown> = {
          originalFilename: filename,
          folderPath,
          ...this.createNullableFilter('projectId', projectId),
        };

        const files = await this.findByFilter(query as TypedQueryFilter<FileEntry>);
        return files;
      },
      'Error finding files by filename in scope',
      { projectId, folderPath, filename }
    );
  }

  /**
   * Find file by storage key
   * Used for serving files via proxy route with proper authentication
   * @param storageKey - The storage key to search for
   */
  async findByStorageKey(storageKey: string): Promise<FileEntry | null> {
    return this.safeQuery(
      async () => {
        const file = await this.findOneByFilter({ storageKey });
        return file;
      },
      'Error finding file by storage key',
      { storageKey }
    );
  }

  /**
   * Every file row that records this storage key. Identical bytes stored twice
   * in one document store share a blob, so more than one row can carry the
   * same `mount-blob:` key; a delete asks this before it lets the bytes go.
   * Throws when the read fails: "no other row" must not be a guess.
   * @param storageKey - The storage key to search for
   */
  async findAllByStorageKey(storageKey: string): Promise<FileEntry[]> {
    return this.safeQuery(
      async () => {
        // Raw rows on purpose: a row the schema would refuse still uses the key.
        const collection = await this.getCollection();
        const rows = await collection.find({ storageKey });
        logger.debug('Found file rows by storage key', { storageKey, count: rows.length });
        return rows;
      },
      'Error finding file rows by storage key',
      { storageKey }
    );
  }

}

