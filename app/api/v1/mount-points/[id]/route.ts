/**
 * Mount Points API v1 - Individual Mount Point Endpoint
 *
 * GET /api/v1/mount-points/[id] - Get mount point details
 * PATCH /api/v1/mount-points/[id] - Update mount point
 * DELETE /api/v1/mount-points/[id] - Delete mount point and associated data
 *
 * Actions:
 * POST /api/v1/mount-points/[id]?action=scan - Trigger scan and embedding
 * POST /api/v1/mount-points/[id]?action=convert | deconvert - Move the store's documents into the database, or out to a folder
 * POST /api/v1/mount-points/[id]?action=sync - Mirror a database store to a server-local directory
 * POST /api/v1/mount-points/[id]?action=move-file | copy-file | link-file | unlink-file
 * POST /api/v1/mount-points/[id]?action=write-file | delete-file
 * POST /api/v1/mount-points/[id]?action=delete-folder | move-folder | copy-folder
 *   (see API.md: folder moves and copies may name another store; a folder
 *   delete may be `recursive`)
 * POST /api/v1/mount-points/[id]?action=reindex | embed
 *
 * The route parses and answers. What a store may have done to it, and in what
 * order, is `lib/mount-index/store-admin.ts`; what a file or folder may have
 * done to it is `file-ops.ts` / `folder-ops.ts`.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler } from '@/lib/api/middleware';
import { withActionDispatch, type ActionHandler } from '@/lib/api/middleware/actions';
import type { RequestContext } from '@/lib/api/middleware/context';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { badRequest, conflict, notFound, serverError, successResponse } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/request-body';
import { reindexLinks, enqueueEmbeddingJobsScoped } from '@/lib/mount-index/reindex';
import { detachMountPoint } from '@/lib/mount-index/watcher';
import { copyFile, moveFile, writeFile, deleteFile, linkFile } from '@/lib/mount-index/file-ops';
import { copyFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { unlinkFileFromGroup } from '@/lib/mount-index/link-groups';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { storeAdminFailure } from '@/lib/api/store-admin-failure';
import { deriveMountCapabilities } from '@/lib/mount-index/capabilities';
import { deleteStoreCascade } from '@/lib/mount-index/delete-store-cascade';
import {
  convertStoreToDatabase,
  deconvertStoreToFilesystem,
  scanStore,
  updateStore,
} from '@/lib/mount-index/store-admin';
import { syncMountPoint, SyncRefusedError } from '@/lib/mount-index/sync';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { ManifestMismatchError } from '@/lib/mount-index/sync/manifest';

type IdParams = { id: string };

// ============================================================================
// Request bodies
// ============================================================================

/**
 * Read an action's JSON body against its schema. An absent body is `{}`; a
 * body that is not JSON is the middleware's 400; one that does not fit the
 * schema is a 400 carrying `message`, the action's own wording of what it
 * needs.
 */
async function parseActionBody<S extends z.ZodType>(
  req: NextRequest,
  schema: S,
  message: string | ((error: z.ZodError) => string),
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; response: NextResponse }> {
  const parsed = schema.safeParse(await readJsonBody(req, {}));
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    response: badRequest(typeof message === 'function' ? message(parsed.error) : message),
  };
}

const updateMountPointSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  // basePath may be empty for a database-backed store.
  basePath: z.string().optional(),
  mountType: z.enum(['filesystem', 'obsidian', 'database']).optional(),
  storeType: z.enum(['documents', 'character']).optional(),
  includePatterns: z.array(z.string()).optional(),
  excludePatterns: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
});

const deconvertSchema = z.object({
  targetPath: z.string().min(1),
});

/**
 * The single source of truth for the sync's inputs. The CLI is a thin client
 * and does not re-validate — whatever it sends is judged here, as with every
 * other action on this route.
 */
const syncSchema = z.object({
  targetPath: z.string().min(1),
  dryRun: z.boolean().optional().default(false),
  direction: z.enum(['both', 'to-disk', 'to-store']).optional().default('both'),
  prefer: z.enum(['newer', 'store', 'disk']).optional().default('newer'),
  propagateDeletes: z.boolean().optional().default(true),
  useManifest: z.boolean().optional().default(true),
});

const moveFileSchema = z.object({
  sourcePath: z.string().min(1),
  destMountPointId: z.string().min(1),
  destPath: z.string().min(1),
});

const copyFileSchema = moveFileSchema.extend({
  force: z.boolean().optional(),
});

const deleteFolderSchema = z.object({
  path: z.string().min(1),
  /** Delete everything inside too (each file through the per-file delete). */
  recursive: z.boolean().optional(),
});

const moveFolderSchema = z.object({
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
  /** Another store to move (or copy) the folder into; omitted, this one. */
  destMountPointId: z.string().min(1).optional(),
});

/** `{ path }`: one store-relative file path. */
const filePathSchema = z.object({
  path: z.string().trim().min(1),
});

/** `reindex` / `embed`: an optional path scope, and whether to redo finished work. */
const scopedWorkSchema = z.object({
  path: z.string().optional(),
  force: z.boolean().optional(),
});

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextParamsHandler<IdParams>(
  async (req: NextRequest, { repos }: RequestContext, { id }) => {
    try {
      const mountPoint = await repos.docMountPoints.findById(id);
      if (!mountPoint) {
        return notFound('Mount point');
      }

      // A COUNT, as the list route does: no chunk or embedding is read.
      const embeddedChunkCount =
        (await repos.docMountChunks.countEmbeddedByMountPointIds([id])).get(id) ?? 0;

      // Derived (non-persisted) per-mount capability flags so the file-manager UI
      // can gate verbs from a single server-side source of truth.
      const capabilities = deriveMountCapabilities(mountPoint);

      return successResponse({
        mountPoint: { ...mountPoint, embeddedChunkCount, capabilities },
      });
    } catch (error) {
      logger.error('[Mount Points v1] Error fetching mount point', { mountPointId: id }, error instanceof Error ? error : undefined);
      return serverError('Failed to fetch mount point');
    }
  }
);

// ============================================================================
// PATCH Handler
// ============================================================================

export const PATCH = createContextParamsHandler<IdParams>(
  async (req: NextRequest, _ctx: RequestContext, { id }) => {
    // A validation failure is the middleware's 400, not a 500 (#166).
    const patch = updateMountPointSchema.parse(await req.json());
    try {
      return successResponse({ mountPoint: await updateStore(id, patch) });
    } catch (error) {
      return storeAdminFailure(error, 'update mount point', { mountPointId: id });
    }
  }
);

// ============================================================================
// DELETE Handler
// ============================================================================

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<IdParams>(
  withActionDispatch<IdParams>({}, async (req: NextRequest, { user, repos }: RequestContext, { id }) => {
    try {

      const existing = await repos.docMountPoints.findById(id);
      if (!existing) {
        return notFound('Mount point');
      }

      // Stop the watcher before tearing down the database records
      await detachMountPoint(id).catch((err) => {
        logger.warn('[Mount Points v1] Failed to detach watcher before delete', {
          mountPointId: id,
          error: err instanceof Error ? err.message : String(err),
        });
      });

      // Tear the store down in a single mount-index transaction: chunks, links,
      // GC'd file/document/blob content, folders, and BOTH project and group
      // links, then the mount-point row — a mid-cascade failure rolls the whole
      // thing back rather than minting an orphan (Bug 9).
      const deleted = deleteStoreCascade(id);

      logger.info('[Mount Points v1] Mount point deleted', {
        mountPointId: id,
        name: existing.name,
        chunksDeleted: deleted.chunks,
        linksDeleted: deleted.links,
        filesGC: deleted.files,
        documentsDeleted: deleted.documents,
        blobsDeleted: deleted.blobs,
        foldersDeleted: deleted.folders,
        projectLinksDeleted: deleted.projectLinks,
        groupLinksDeleted: deleted.groupLinks,
        userId: user.id,
      });

      return successResponse({ message: 'Mount point deleted successfully' });
    } catch (error) {
      logger.error('[Mount Points v1] Error deleting mount point', { mountPointId: id }, error instanceof Error ? error : undefined);
      return serverError('Failed to delete mount point');
    }
  })
);

// ============================================================================
// Store actions: scan, convert, deconvert, sync
// ============================================================================

const handleScan: ActionHandler<IdParams> = async (_req, _ctx, { id }) => {
  try {
    return successResponse(await scanStore(id));
  } catch (error) {
    return storeAdminFailure(error, 'scan mount point', { mountPointId: id });
  }
};

const handleConvert: ActionHandler<IdParams> = async (_req, _ctx, { id }) => {
  try {
    return successResponse(await convertStoreToDatabase(id));
  } catch (error) {
    return storeAdminFailure(error, 'convert mount point', { mountPointId: id });
  }
};

const handleDeconvert: ActionHandler<IdParams> = async (req, _ctx, { id }) => {
  const body = await parseActionBody(req, deconvertSchema, 'Deconvert requires a non-empty targetPath');
  if (!body.ok) return body.response;
  try {
    return successResponse(await deconvertStoreToFilesystem(id, body.data.targetPath));
  } catch (error) {
    return storeAdminFailure(error, 'deconvert mount point', { mountPointId: id });
  }
};

const handleSync: ActionHandler<IdParams> = async (req, { user, repos }, { id }) => {
  const body = await parseActionBody(
    req,
    syncSchema,
    (error) => `Invalid sync request: ${error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`,
  );
  if (!body.ok) return body.response;

  try {
    const mountPoint = await repos.docMountPoints.findById(id);
    if (!mountPoint) {
      return notFound('Mount point');
    }

    logger.info('[Mount Points v1] Sync requested', {
      mountPointId: id,
      name: mountPoint.name,
      targetPath: body.data.targetPath,
      dryRun: body.data.dryRun,
      direction: body.data.direction,
      prefer: body.data.prefer,
      userId: user.id,
    });

    const report = await syncMountPoint(mountPoint, body.data);

    logger.info('[Mount Points v1] Sync complete', {
      mountPointId: id,
      targetPath: report.targetPath,
      dryRun: report.dryRun,
      ...report.summary,
      elapsedMs: report.elapsedMs,
    });

    return successResponse(report);
  } catch (error) {
    if (error instanceof SyncRefusedError) {
      // The store is the wrong kind, archived, or busy — all of which the
      // operator can act on, none of which is a server fault.
      return error.code === 'SYNC_IN_PROGRESS' || error.code === 'CONVERSION_IN_PROGRESS' ||
             error.code === 'SCAN_IN_PROGRESS'
        ? conflict(error.message)
        : badRequest(error.message);
    }
    if (error instanceof ManifestMismatchError) {
      return conflict(error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return badRequest(
        `${message}. The path is resolved on the server: under Docker it must sit inside a bind mount ` +
        `(see 'quilltap docs docker-mounts').`
      );
    }
    logger.error(
      '[Mount Points v1] Error syncing mount point',
      { mountPointId: id },
      error instanceof Error ? error : undefined
    );
    return serverError(`Failed to sync mount point: ${message}`);
  }
};

// ============================================================================
// File and folder actions
// ============================================================================

/**
 * A file or folder action that is "parse the body, run one file op, answer
 * with its result": the body's schema, the 400 it answers when the body does
 * not fit, a verb phrase for logs and failures, and the op itself.
 */
function fileOpAction<S extends z.ZodType, R extends object | null>(spec: {
  schema: S;
  invalid: string;
  label: string;
  run: (mountPointId: string, body: z.infer<S>) => Promise<R>;
  /** When set and true for the result, the op found nothing: a 404 naming `missingLabel`. */
  missing?: (result: R) => boolean;
  missingLabel?: string;
}): ActionHandler<IdParams> {
  return async (req, { user }, { id }) => {
    const body = await parseActionBody(req, spec.schema, spec.invalid);
    if (!body.ok) return body.response;
    try {
      const result = await spec.run(id, body.data);
      if (spec.missing?.(result)) {
        logger.debug('[Mount Points v1] File operation found nothing at the path', {
          operation: spec.label,
          mountPointId: id,
        });
        return notFound(spec.missingLabel ?? 'File');
      }
      logger.info('[Mount Points v1] File operation completed', {
        operation: spec.label,
        ...(result ?? {}),
        userId: user.id,
      });
      return successResponse(result);
    } catch (err) {
      return fileOpFailure(err, spec.label, { mountPointId: id });
    }
  };
}

const handleMoveFile = fileOpAction({
  schema: moveFileSchema,
  invalid: 'Move requires sourcePath, destMountPointId, and destPath',
  label: 'move file',
  run: (id, body) => moveFile({ sourceMountPointId: id, ...body }),
});

const handleCopyFile = fileOpAction({
  schema: copyFileSchema,
  invalid: 'Copy requires sourcePath, destMountPointId, and destPath',
  label: 'copy file',
  run: (id, body) => copyFile({ sourceMountPointId: id, ...body }),
});

const handleLinkFile = fileOpAction({
  schema: moveFileSchema,
  invalid: 'Link requires sourcePath, destMountPointId, and destPath',
  label: 'link file',
  run: (id, body) => linkFile({ sourceMountPointId: id, ...body }),
});

const handleDeleteFile = fileOpAction({
  schema: filePathSchema,
  invalid: 'Missing "path" field',
  label: 'delete file',
  run: (id, body) => deleteFile({ mountPointId: id, relativePath: body.path }),
  // Same answer as `DELETE .../files/<path>`: nothing at the path is a 404.
  missing: (result) => result.deleted === false,
  missingLabel: 'File',
});

const handleDeleteFolder = fileOpAction({
  schema: deleteFolderSchema,
  invalid: 'Delete folder requires a non-empty path',
  label: 'delete folder',
  run: (id, body) => deleteFolder({ mountPointId: id, relativePath: body.path, recursive: body.recursive }),
});

const handleMoveFolder = fileOpAction({
  schema: moveFolderSchema,
  invalid: 'Move folder requires fromPath and toPath',
  label: 'move folder',
  run: (id, body) => moveFolder({ mountPointId: id, ...body }),
});

const handleCopyFolder = fileOpAction({
  schema: moveFolderSchema,
  invalid: 'Copy folder requires fromPath and toPath',
  label: 'copy folder',
  run: (id, body) => copyFolder({ mountPointId: id, ...body }),
});

/**
 * `{ path }`: take a file out of its hard-link group. It keeps its content
 * and forks on its next write; a group left with one member dissolves.
 */
const handleUnlinkFile = fileOpAction({
  schema: filePathSchema,
  invalid: 'Unlink requires a non-empty path',
  label: 'unlink file',
  run: (id, body) => unlinkFileFromGroup(id, body.path),
  missing: (result) => result === null,
  missingLabel: 'File',
});

const handleWriteFile: ActionHandler<IdParams> = async (req, { user }, { id }) => {
  try {
    const contentType = req.headers.get('content-type') || '';
    if (!contentType.includes('multipart/form-data')) {
      return badRequest('Expected multipart/form-data');
    }
    const form = await req.formData();
    const file = form.get('file');
    const relativePath = String(form.get('path') ?? '').trim();
    const force = String(form.get('force') ?? '').toLowerCase() === 'true';
    if (!(file instanceof File)) {
      return badRequest('Missing "file" field in multipart body');
    }
    if (!relativePath) {
      return badRequest('Missing "path" field');
    }
    const data = Buffer.from(await file.arrayBuffer());
    const result = await writeFile({
      mountPointId: id,
      relativePath,
      data,
      force,
    });
    logger.info('[Mount Points v1] Wrote file', {
      ...result,
      userId: user.id,
    });
    return successResponse(result);
  } catch (err) {
    return fileOpFailure(err, 'write file', { mountPointId: id });
  }
};

// ============================================================================
// Index actions: reindex, embed
// ============================================================================

/**
 * `reindex` and `embed` are the same request (a store, an optional path scope,
 * `force`) handed to two different passes over the store's links.
 */
function scopedWorkAction(
  verb: 'Reindex' | 'Embed',
  run: (mountPoint: DocMountPoint, options: { path?: string; force?: boolean }) => Promise<object>,
): ActionHandler<IdParams> {
  return async (req, { repos }, { id }) => {
    const mountPoint = await repos.docMountPoints.findById(id);
    if (!mountPoint) return notFound('Mount point');

    const body = await parseActionBody(req, scopedWorkSchema, `${verb} takes an optional "path" (string) and "force" (boolean)`);
    if (!body.ok) return body.response;

    logger.info(`[Mount Points v1] ${verb} requested`, {
      mountPointId: id,
      name: mountPoint.name,
      path: body.data.path,
      force: !!body.data.force,
    });

    try {
      const result = await run(mountPoint, body.data);
      return successResponse({ mountPointId: id, mountName: mountPoint.name, ...result });
    } catch (error) {
      // A scope that is no store path (`../x`) is a refusal, answered as one.
      if (error instanceof FileOpError) return fileOpFailure(error, verb.toLowerCase(), { mountPointId: id });
      logger.error(
        `[Mount Points v1] ${verb} failed`,
        { mountPointId: id },
        error instanceof Error ? error : undefined,
      );
      return serverError(`${verb} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

const handleReindex = scopedWorkAction('Reindex', reindexLinks);
const handleEmbed = scopedWorkAction('Embed', enqueueEmbeddingJobsScoped);

// ============================================================================
// POST Handler (Action Dispatch)
// ============================================================================

export const POST = createContextParamsHandler<IdParams>(
  withActionDispatch<IdParams>({
    scan: handleScan,
    convert: handleConvert,
    deconvert: handleDeconvert,
    sync: handleSync,
    'move-file': handleMoveFile,
    'copy-file': handleCopyFile,
    'link-file': handleLinkFile,
    'unlink-file': handleUnlinkFile,
    'write-file': handleWriteFile,
    'delete-file': handleDeleteFile,
    'delete-folder': handleDeleteFolder,
    'move-folder': handleMoveFolder,
    'copy-folder': handleCopyFolder,
    reindex: handleReindex,
    embed: handleEmbed,
  })
);
