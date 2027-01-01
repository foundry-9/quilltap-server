/**
 * Mount Points API v1 - Individual Mount Point Endpoint
 *
 * GET /api/v1/mount-points/[id] - Get mount point details
 * GET /api/v1/mount-points/[id]?action=leftovers - The files that cut-off saves left in the store's folder
 * PATCH /api/v1/mount-points/[id] - Update mount point
 * DELETE /api/v1/mount-points/[id] - Delete mount point and associated data
 *
 * Actions:
 * POST /api/v1/mount-points/[id]?action=scan - Trigger scan and embedding
 * POST /api/v1/mount-points/[id]?action=convert | deconvert - Move the store's documents into the database, or out to a folder
 * POST /api/v1/mount-points/[id]?action=sync - Mirror a database store to a server-local directory
 * POST /api/v1/mount-points/[id]?action=move-file | copy-file | link-file | unlink-file
 * POST /api/v1/mount-points/[id]?action=write-file | delete-file
 *   (a file in use is not deleted unless the body says `dissociate`)
 * POST /api/v1/mount-points/[id]?action=delete-folder | move-folder | copy-folder
 *   (see API.md: folder moves and copies may name another store; a folder
 *   delete may be `recursive`, and is then refused while a file inside is in
 *   use unless it says `dissociate`)
 * POST /api/v1/mount-points/[id]?action=remove-leftover | keep-leftover
 * POST /api/v1/mount-points/[id]?action=reindex | embed
 *
 * The route parses and answers. What a store may have done to it, and in what
 * order, is `lib/mount-index/store-admin.ts`; what a file or folder may have
 * done to it is `file-ops.ts` / `folder-ops.ts`.
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import { withActionDispatch, type ActionHandler } from '@/lib/api/middleware/actions';
import type { RequestContext } from '@/lib/api/middleware/context';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { badRequest, conflict, errorResponse, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/request-body';
import { reindexLinks, enqueueEmbeddingJobsScoped } from '@/lib/mount-index/reindex';
import { copyFile, moveFile, writeFile, linkFile } from '@/lib/mount-index/file-ops';
import { copyFolder, deleteFolder, moveFolder } from '@/lib/mount-index/folder-ops';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { keepLeftover, listLeftovers, removeLeftover } from '@/lib/mount-index/store-leftovers';
import { unlinkFileFromGroup } from '@/lib/mount-index/link-groups';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { fileInUseResponse } from '@/lib/api/stored-file-delete';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { FolderInUseError } from '@/lib/mount-index/folder-in-use-error';
import { storeAdminFailure } from '@/lib/api/store-admin-failure';
import { deriveMountCapabilities } from '@/lib/mount-index/capabilities';
import { storesBuiltIn, storesOfArchivedCharacters, storesStrandedInFolder, storesThatMayDeconvert } from '@/lib/mount-index/deconvert-rule';
import {
  convertStoreToDatabase,
  deconvertStoreToFilesystem,
  deleteStore,
  scanStore,
  updateStore,
} from '@/lib/mount-index/store-admin';
import { syncMountPoint, SyncRefusedError } from '@/lib/mount-index/sync';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { ManifestMismatchError } from '@/lib/mount-index/sync/manifest';
import { API } from '@/lib/api/contract';
import {
  copyFileSchema,
  deconvertSchema,
  deleteFileSchema,
  deleteFolderSchema,
  filePathSchema,
  leftoverSchema,
  moveFileSchema,
  moveFolderSchema,
  scopedWorkSchema,
  syncSchema,
  updateMountPointSchema,
} from '@/lib/api/contract/schemas/mount-points';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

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
  req: Request,
  schema: S,
  message: string | ((error: z.ZodError) => string),
): Promise<{ ok: true; data: z.infer<S> } | { ok: false; response: ApiResponse }> {
  const parsed = schema.safeParse(await readJsonBody(req, {}));
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    response: badRequest(typeof message === 'function' ? message(parsed.error) : message),
  };
}

// ============================================================================
// GET Handler
// ============================================================================

const handleLeftovers: ActionHandler<IdParams> = async (_req, _ctx, { id }) => {
  try {
    return successResponse(await listLeftovers(id));
  } catch (error) {
    return fileOpFailure(error, 'list leftover files', { mountPointId: id });
  }
};

const handleGetStore: ActionHandler<IdParams> = async (_req, { repos }, { id }) => {
  try {
    const mountPoint = await repos.docMountPoints.findById(id);
    if (!mountPoint) {
      return notFound('Mount point');
    }

    // A COUNT, as the list route does: no chunk or embedding is read.
    const embeddedChunkCount =
      (await repos.docMountChunks.countEmbeddedByMountPointIds([id])).get(id) ?? 0;

    // As the list says it; left out when the owners could not be read.
    const mayDeconvert = (await storesThatMayDeconvert([mountPoint]))?.has(id);
    const strandedInFolder = (await storesStrandedInFolder([mountPoint]))?.has(id);
    const builtIn = (await storesBuiltIn([mountPoint]))?.has(id);
    const ownerArchived = (await storesOfArchivedCharacters([mountPoint]))?.has(id);

    // Derived (non-persisted) per-mount capability flags so the file-manager UI
    // can gate verbs from a single server-side source of truth. An owner that
    // could not be read refuses a write, so nothing is offered that would be.
    const capabilities = deriveMountCapabilities(mountPoint, { ownerArchived: ownerArchived ?? true });

    return successResponse({
      mountPoint: { ...mountPoint, embeddedChunkCount, capabilities, mayDeconvert, strandedInFolder, builtIn, ownerArchived },
    });
  } catch (error) {
    logger.error('[Mount Points v1] Error fetching mount point', { mountPointId: id }, toError(error));
    return serverError('Failed to fetch mount point');
  }
};

export const GET = createContextParamsHandler<IdParams>(
  withActionDispatch(API['/api/v1/mount-points/[id]'].GET, { leftovers: handleLeftovers }, handleGetStore)
);

// ============================================================================
// PATCH Handler
// ============================================================================

// No actions on PATCH: an unknown `?action=` is a 400, never an update.
export const PATCH = createContextParamsHandler<IdParams>(
  async (req: Request, _ctx: RequestContext, { id }) => {
    // A validation failure is the middleware's 400, not a 500 (#166).
    const patch = updateMountPointSchema.parse(await req.json());
    try {
      return successResponse({ mountPoint: await updateStore(id, patch) });
    } catch (error) {
      return storeAdminFailure(error, 'update mount point', { mountPointId: id }, patch.basePath ? [patch.basePath] : []);
    }
  }
);

// ============================================================================
// DELETE Handler
// ============================================================================

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<IdParams>(
  async (_req: Request, _ctx: RequestContext, { id }) => {
    try {
      const { warning } = await deleteStore(id);
      return successResponse({ message: 'Mount point deleted successfully', ...(warning ? { warning } : {}) });
    } catch (error) {
      return storeAdminFailure(error, 'delete mount point', { mountPointId: id });
    }
  }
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
    return storeAdminFailure(error, 'deconvert mount point', { mountPointId: id }, [body.data.targetPath]);
  }
};

const handleSync: ActionHandler<IdParams> = async (req, { repos }, { id }) => {
  const body = await parseActionBody(
    req,
    syncSchema,
    (error) => `Invalid sync request: ${error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`,
  );
  if (!body.ok) return body.response;
  // The folder just typed may be said back.
  const typed = [body.data.targetPath];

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
    });

    const report = await syncMountPoint(mountPoint, body.data, { watchRemoval: closingOpenDocuments(repos) });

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
      // The store is the wrong kind, archived, frozen or busy — all of which the
      // operator can act on, none of which is a server fault.
      return error.code === 'SYNC_IN_PROGRESS' || error.code === 'CONVERSION_IN_PROGRESS' ||
             error.code === 'SCAN_IN_PROGRESS' || error.code === 'STORE_DISABLED'
        ? errorResponse(error.message, 409, { typed })
        : errorResponse(error.message, 400, { typed });
    }
    // The store was deleted while the sync was being planned.
    if (error instanceof FileOpError) return fileOpFailure(error, 'sync', { mountPointId: id });
    if (error instanceof ManifestMismatchError) {
      return conflict(error.message);
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      logger.debug('[Mount Points v1] Sync folder is not there', { mountPointId: id, error: getErrorMessage(error) });
      return errorResponse(
        `${body.data.targetPath} does not exist. The path is resolved on the server: under Docker it must sit inside a bind mount ` +
        `(see 'quilltap stores docker-mounts').`,
        400,
        { typed },
      );
    }
    logger.error(
      '[Mount Points v1] Error syncing mount point',
      { mountPointId: id },
      toError(error)
    );
    return errorResponse(`Failed to sync mount point: ${publicErrorMessage(error, undefined, typed)}`, 500, { typed });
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
  /** An error this action answers in its own way; null leaves it to `fileOpFailure`. */
  refusal?: (error: unknown) => ApiResponse | null;
}): ActionHandler<IdParams> {
  return async (req, _ctx, { id }) => {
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
      });
      return successResponse(result);
    } catch (err) {
      const refusal = spec.refusal?.(err);
      if (refusal) {
        logger.debug('[Mount Points v1] File operation refused', { operation: spec.label, mountPointId: id });
        return refusal;
      }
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

/** `DELETE .../files/<path>` as an action: the same door, the same answers. */
const handleDeleteFile: ActionHandler<IdParams> = async (req, { repos }, { id }) => {
  const body = await parseActionBody(req, deleteFileSchema, 'Delete requires a non-empty "path"; "dissociate" is true or false');
  if (!body.ok) return body.response;
  const { path, dissociate } = body.data;
  try {
    const result = await deleteStoreFileAtPath(id, path, { dissociate: dissociate === true, watchRemoval: closingOpenDocuments(repos) }, repos);
    logger.info('[Mount Points v1] Delete through the delete-file action', {
      mountPointId: id,
      relativePath: path,
      dissociate: dissociate === true,
      status: result.status,
    });
    if (result.status === 'in-use') return fileInUseResponse(result.associations);
    if (result.status === 'not-found') return notFound('File');
    return successResponse({ deleted: true, mountPointId: result.mountPointId, path: result.relativePath, ...('uploadKept' in result ? { uploadKept: true } : {}) });
  } catch (error) {
    return fileOpFailure(error, 'delete file', { mountPointId: id, relativePath: path });
  }
};

const handleDeleteFolder = fileOpAction({
  schema: deleteFolderSchema,
  invalid: 'Delete folder requires a non-empty path',
  label: 'delete folder',
  run: (id, body) =>
    deleteFolder({
      mountPointId: id, relativePath: body.path, recursive: body.recursive, dissociate: body.dissociate, watchRemoval: closingOpenDocuments(),
    }),
  // The same answer every other stored-file delete gives for a file in use.
  refusal: (error) => (error instanceof FolderInUseError ? fileInUseResponse(error.associations) : null),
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

const LEFTOVER_BODY = 'Name the leftover file as the list gives it: "path", "sizeBytes" and "mtimeMs"';

const handleRemoveLeftover = fileOpAction({
  schema: leftoverSchema,
  invalid: LEFTOVER_BODY,
  label: 'remove leftover file',
  run: (id, body) => removeLeftover(id, body),
});

const handleKeepLeftover = fileOpAction({
  schema: leftoverSchema,
  invalid: LEFTOVER_BODY,
  label: 'keep leftover file',
  run: (id, body) => keepLeftover(id, body),
});

const handleWriteFile: ActionHandler<IdParams> = async (req, _ctx, { id }) => {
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
        toError(error),
      );
      return serverError(`${verb} failed: ${publicErrorMessage(error)}`);
    }
  };
}

const handleReindex = scopedWorkAction('Reindex', reindexLinks);
const handleEmbed = scopedWorkAction('Embed', enqueueEmbeddingJobsScoped);

// ============================================================================
// POST Handler (Action Dispatch)
// ============================================================================

export const POST = createContextParamsHandler<IdParams>(
  withActionDispatch(API['/api/v1/mount-points/[id]'].POST, {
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
    'remove-leftover': handleRemoveLeftover,
    'keep-leftover': handleKeepLeftover,
    reindex: handleReindex,
    embed: handleEmbed,
  })
);
