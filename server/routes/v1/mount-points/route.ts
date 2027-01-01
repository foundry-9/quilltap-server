/**
 * Mount Points API v1 - Collection Endpoint
 *
 * GET /api/v1/mount-points - List all mount points
 * GET /api/v1/mount-points?action=stray-files - Count files found loose in the files directory
 * GET /api/v1/mount-points?action=search-files&q=… - Find documents by file name or path (the composer's `#` menu)
 * POST /api/v1/mount-points - Create a new mount point
 * POST /api/v1/mount-points?action=semantic-search - Search document chunks by meaning
 * POST /api/v1/mount-points?action=settle-stray-files - File the loose files into the Uploads store, or discard them
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { created, storeWriteErrorResponse, serverError, badRequest, conflict, errorResponse, successResponse, type ApiResponse } from '@/lib/api/responses';
import { storeAdminFailure } from '@/lib/api/store-admin-failure';
import { storesBuiltIn, storesOfArchivedCharacters, storesStrandedInFolder, storesThatMayDeconvert } from '@/lib/mount-index/deconvert-rule';
import { createStore } from '@/lib/mount-index/store-admin';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import {
  searchDocumentFiles,
  DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT,
  DOCUMENT_FILE_SEARCH_MAX_LIMIT,
} from '@/lib/mount-index/document-file-search';
import { resolveSearchableStores, storesNotSearched } from '@/lib/mount-index/searchable-stores';
import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { settleStrayFiles, StrayFilesNotReadyError, surveyStrayFiles } from '@/lib/files/stray-files';
import {
  generateEmbeddingForUser,
  EmbeddingDimensionMismatchError,
} from '@/lib/embedding/embedding-service';
import { API } from '@/lib/api/contract';
import {
  createMountPointSchema,
  semanticSearchSchema,
  settleStrayFilesSchema,
} from '@/lib/api/contract/schemas/mount-points';
import { toError } from '@/lib/error-utils';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req: Request, ctx) =>
  dispatchAction(
    req,
    API['/api/v1/mount-points'].GET,
    {
      'stray-files': () => handleStrayFilesSurvey(ctx),
      'search-files': () => handleSearchFiles(req),
    },
    () => handleListMountPoints(ctx)
  )
);

async function handleListMountPoints({ repos }: RequestContext): Promise<ApiResponse> {
  try {

    const mountPoints = await repos.docMountPoints.findAll();

    // Sort by createdAt descending
    mountPoints.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Compute embedded chunk counts per mount point via a cheap GROUP BY —
    // no BLOBs hydrated.
    const mountPointIds = mountPoints.map(mp => mp.id);
    const embeddedCountMap = mountPointIds.length > 0
      ? await repos.docMountChunks.countEmbeddedByMountPointIds(mountPointIds)
      : new Map<string, number>();

    // The Files page and the attachment picker's General source browse the
    // Quilltap Uploads store; the list says which row it is so neither has
    // to find it by name.
    const uploadsMountPointId = await getUserUploadsMountPointId();

    // Null when the owners could not be read: the field is then left out.
    const mayDeconvert = await storesThatMayDeconvert(mountPoints);
    const stranded = await storesStrandedInFolder(mountPoints);
    const builtIn = await storesBuiltIn(mountPoints);
    const archived = await storesOfArchivedCharacters(mountPoints);

    // Enrich mount points with embedded chunk count
    const enriched = mountPoints.map(mp => ({
      ...mp,
      embeddedChunkCount: embeddedCountMap.get(mp.id) || 0,
      isUploadsStore: mp.id === uploadsMountPointId,
      mayDeconvert: mayDeconvert?.has(mp.id),
      strandedInFolder: stranded?.has(mp.id),
      builtIn: builtIn?.has(mp.id),
      ownerArchived: archived?.has(mp.id),
    }));

    logger.debug('[Mount Points v1] Listed mount points', {
      count: enriched.length,
      hasUploadsStore: enriched.some(mp => mp.isUploadsStore),
    });

    return successResponse({ mountPoints: enriched });
  } catch (error) {
    logger.error('[Mount Points v1] Error fetching mount points', {}, toError(error));
    return serverError('Failed to fetch mount points');
  }
}

// ============================================================================
// File search by name and path (the composer's `#` document menu)
// ============================================================================

const searchFilesQuerySchema = z.object({
  q: z.string().trim().min(1, 'q is required'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(DOCUMENT_FILE_SEARCH_MAX_LIMIT)
    .optional()
    .default(DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT),
  mountPointIds: z
    .string()
    .optional()
    .transform((value) => (value ? value.split(',').map((id) => id.trim()).filter(Boolean) : undefined)),
});

async function handleSearchFiles(req: Request): Promise<ApiResponse> {
  const params = requestUrl(req).searchParams;
  const parsed = searchFilesQuerySchema.safeParse({
    q: params.get('q') ?? '',
    limit: params.get('limit') ?? undefined,
    mountPointIds: params.get('mountPointIds') ?? undefined,
  });
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message ?? 'Invalid search parameters');
  }
  const { q, limit, mountPointIds } = parsed.data;

  try {
    const { results, ...notSearched } = await searchDocumentFiles(q, { limit, mountPointIds });
    logger.debug('[Mount Points v1] Searched files by name and path', {
      queryLength: q.length,
      limit,
      mountPointIds: mountPointIds?.length ?? null,
      results: results.length,
      ...notSearched,
    });
    return successResponse({ results, ...notSearched });
  } catch (error) {
    logger.error('[Mount Points v1] Error searching files by name', {}, toError(error));
    return serverError('Failed to search files');
  }
}

// ============================================================================
// Stray files (loose in the files directory, in no store)
// ============================================================================

async function handleStrayFilesSurvey({ repos }: RequestContext): Promise<ApiResponse> {
  try {
    return successResponse(await surveyStrayFiles(repos));
  } catch (error) {
    logger.error('[Mount Points v1] Error surveying stray files', {}, toError(error));
    return serverError('Failed to survey stray files');
  }
}

async function handleSettleStrayFiles(req: Request, { repos }: RequestContext): Promise<ApiResponse> {
  const { mode } = settleStrayFilesSchema.parse(await req.json());
  try {
    return successResponse(await settleStrayFiles(repos, mode));
  } catch (error) {
    if (error instanceof StrayFilesNotReadyError) {
      logger.debug('[Mount Points v1] Stray files settle refused until the start-up filing finishes', { mode });
      return conflict(error.message);
    }
    const noRoom = storeWriteErrorResponse(error);
    if (noRoom) return noRoom;
    logger.error('[Mount Points v1] Error settling stray files', { mode }, toError(error));
    return serverError('Failed to settle stray files');
  }
}

// ============================================================================
// POST Handler
// ============================================================================

async function handleSemanticSearch(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return badRequest('Request body must be JSON');
  }
  const parsed = semanticSearchSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message ?? 'Invalid request body');
  }
  const { query, mountPointIds, projectId, pathPrefix, top, threshold } = parsed.data;

  // An `EmbeddingError` says why the query could not be embedded: the middleware's 400.
  const embedding = await generateEmbeddingForUser(query, undefined, { priority: 'interactive' });

  try {
    // No scope is a search of everything, which says what it could not read.
    const everything = mountPointIds || projectId ? null : await resolveSearchableStores();
    const notSearched = everything ? storesNotSearched(everything) : {};
    const scope = projectId && !mountPointIds
      ? { projectId }
      : { mountPointIds: mountPointIds ?? (everything?.stores ?? []).map((store) => store.id) };
    const results = await searchDocumentChunks(embedding.embedding, {
      ...scope,
      pathPrefix,
      limit: top,
      minScore: threshold,
      query,
      // Operator Document-Mode search: the human sees every document, including
      // those flagged character_read:false. The per-character retrieval paths
      // (knowledge injector, search tool, etc.) keep the default filtering.
      includeBlocked: true,
    });
    logger.debug('[Mount Points v1] Searched documents by meaning', {
      scope: everything ? 'everything' : Object.keys(scope)[0],
      results: results.length,
      ...notSearched,
    });
    return successResponse({
      results,
      count: results.length,
      query,
      embeddingModel: embedding.model,
      embeddingDimensions: embedding.dimensions,
      ...notSearched,
    });
  } catch (err) {
    if (err instanceof EmbeddingDimensionMismatchError) {
      return errorResponse(err.message, 400, {
        code: 'EMBEDDING_DIMENSION_MISMATCH',
        extra: { queryDimensions: err.queryLength, storedDimensions: err.storedLength },
      });
    }
    throw err;
  }
}

export const POST = createContextHandler(async (req: Request, ctx) =>
  dispatchAction(
    req,
    API['/api/v1/mount-points'].POST,
    {
      'semantic-search': () => handleSemanticSearch(req),
      'settle-stray-files': () => handleSettleStrayFiles(req, ctx),
    },
    () => handleCreateMountPoint(req)
  )
);

async function handleCreateMountPoint(req: Request): Promise<ApiResponse> {
  const input = createMountPointSchema.parse(await req.json());
  try {
    return created(await createStore(input));
  } catch (error) {
    return storeAdminFailure(error, 'create mount point', { name: input.name });
  }
}
