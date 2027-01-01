/**
 * Request schemas for the `/api/v1/mount-points` routes (The Scriptorium).
 * The routes parse with these objects and the registry
 * (`../resources/mount-points.ts`) declares them, so the two never disagree.
 * Data layer: imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/mount-points
// ============================================================================

export const createMountPointSchema = z.object({
  name: z.string().min(1, 'Name is required').max(200),
  // basePath is only meaningful for filesystem/obsidian mounts. Database-backed
  // stores (mountType === 'database') persist everything inside
  // quilltap-mount-index.db and ignore this value.
  basePath: z.string().optional().default(''),
  mountType: z.enum(['filesystem', 'obsidian', 'database']).optional().default('filesystem'),
  storeType: z.enum(['documents', 'character']).optional().default('documents'),
  includePatterns: z.array(z.string()).optional(),
  excludePatterns: z.array(z.string()).optional(),
  enabled: z.boolean().optional().default(true),
}).refine(
  (data) => data.mountType === 'database' || (data.basePath && data.basePath.length > 0),
  { message: 'Base path is required for filesystem and obsidian mount types', path: ['basePath'] }
);

export const settleStrayFilesSchema = z.object({
  mode: z.enum(['file', 'discard']),
}).strict();

export const semanticSearchSchema = z.object({
  query: z.string().min(1, 'Query is required'),
  mountPointIds: z.array(z.string()).optional(),
  projectId: z.string().optional(),
  pathPrefix: z.string().optional(),
  top: z.number().int().positive().max(500).optional().default(20),
  threshold: z.number().min(0).max(1).optional().default(0.5),
});

/** Describes what `GET /api/v1/mount-points?action=search-files` reads; the handler does not parse with it. */
export const searchFilesQuery = z.object({
  q: z.string().optional(),
  limit: z.string().optional(),
  mountPointIds: z.string().optional(),
});

// ============================================================================
// /api/v1/mount-points/[id]
// ============================================================================

export const updateMountPointSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  // basePath may be empty for a database-backed store.
  basePath: z.string().optional(),
  mountType: z.enum(['filesystem', 'obsidian', 'database']).optional(),
  storeType: z.enum(['documents', 'character']).optional(),
  includePatterns: z.array(z.string()).optional(),
  excludePatterns: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

export const deconvertSchema = z.object({
  targetPath: z.string().min(1),
});

/**
 * The single source of truth for the sync's inputs. The CLI is a thin client
 * and does not re-validate — whatever it sends is judged here, as with every
 * other action on this route.
 */
export const syncSchema = z.object({
  targetPath: z.string().min(1),
  dryRun: z.boolean().optional().default(false),
  direction: z.enum(['both', 'to-disk', 'to-store']).optional().default('both'),
  prefer: z.enum(['newer', 'store', 'disk']).optional().default('newer'),
  propagateDeletes: z.boolean().optional().default(true),
  useManifest: z.boolean().optional().default(true),
});

export const moveFileSchema = z.object({
  sourcePath: z.string().min(1),
  destMountPointId: z.string().min(1),
  destPath: z.string().min(1),
});

export const copyFileSchema = moveFileSchema.extend({
  force: z.boolean().optional(),
});

export const deleteFolderSchema = z.object({
  path: z.string().min(1),
  /** Delete everything inside too (each file through the stored-file delete). */
  recursive: z.boolean().optional(),
  /** Take the files inside out of whatever uses them; without it a folder holding a file in use is refused. */
  dissociate: z.boolean().optional(),
});

export const moveFolderSchema = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
  /** Another store to move (or copy) the folder into; omitted, this one. */
  destMountPointId: z.string().min(1).optional(),
});

/** `{ path }`: one store-relative file path. */
export const filePathSchema = z.object({
  path: z.string().trim().min(1),
});

/** `delete-file`: the file, and whether to take it out of whatever uses it; without that a file in use is refused. */
export const deleteFileSchema = filePathSchema.extend({
  dissociate: z.boolean().optional(),
});

/**
 * `remove-leftover` / `keep-leftover`: a file that a cut-off save left, as
 * `GET …?action=leftovers` listed it. One that has changed since is refused.
 */
export const leftoverSchema = z.object({
  path: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  mtimeMs: z.number().int(),
}).strict();

/** `reindex` / `embed`: an optional path scope, and whether to redo finished work. */
export const scopedWorkSchema = z.object({
  path: z.string().optional(),
  force: z.boolean().optional(),
});

// ============================================================================
// /api/v1/mount-points/[id]/blobs, /blobs/[...path]
// ============================================================================

/** Describes what `GET /api/v1/mount-points/[id]/blobs` reads; the handler does not parse with it. */
export const listBlobsQuery = z.object({
  folder: z.string().optional(),
});

/** Describes what `GET /api/v1/mount-points/[id]/blobs/[...path]` reads; the handler does not parse with it. */
export const readBlobQuery = z.object({
  download: z.string().optional(),
});

/** The longest caption a store file may carry. */
export const MAX_FILE_DESCRIPTION_LENGTH = 10_000;

/** The body of a caption-only update: `description` is required. */
export const descriptionBodySchema = z.object({
  description: z.string().max(MAX_FILE_DESCRIPTION_LENGTH),
});

// ============================================================================
// /api/v1/mount-points/[id]/files/[...path]
// ============================================================================

export const readQuerySchema = z.object({
  encoding: z.enum(['utf-8', 'base64']).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100_000).optional(),
  raw: z.coerce.boolean().optional(),
});

/**
 * Describes what `GET /api/v1/mount-points/[id]/files/[...path]` reads: the
 * names `readQuerySchema` parses, plus `download`, which `dispositionFor`
 * reads for a raw read. The handler parses with `readQuerySchema`, not this.
 */
export const readFileQuery = readQuerySchema.extend({
  download: z.string().optional(),
});

/** The body of the item `PATCH`: a new path, a caption, or both. */
export const patchBodySchema = z
  .object({
    description: z.string().max(MAX_FILE_DESCRIPTION_LENGTH).optional(),
    rename: z.string().min(1).optional(),
  })
  .refine(v => v.description !== undefined || v.rename !== undefined, {
    message: 'PATCH requires "description" or "rename"',
  });

// ============================================================================
// /api/v1/mount-points/[id]/folders
// ============================================================================

export const createFolderSchema = z.object({
  path: z.string().min(1).max(1024),
});
