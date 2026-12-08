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

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { created, serverError, badRequest, successResponse } from '@/lib/api/responses';
import { storeAdminFailure } from '@/lib/api/store-admin-failure';
import { createStore } from '@/lib/mount-index/store-admin';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import {
  searchDocumentFiles,
  DOCUMENT_FILE_SEARCH_DEFAULT_LIMIT,
  DOCUMENT_FILE_SEARCH_MAX_LIMIT,
} from '@/lib/mount-index/document-file-search';
import { getUserUploadsMountPointId } from '@/lib/instance-settings';
import { settleStrayFiles, surveyStrayFiles } from '@/lib/files/stray-files';
import {
  generateEmbeddingForUser,
  EmbeddingDimensionMismatchError,
  EmbeddingError,
} from '@/lib/embedding/embedding-service';
import { API } from '@/lib/api/contract';

// ============================================================================
// Schemas
// ============================================================================

const createMountPointSchema = z.object({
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

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req: NextRequest, ctx) =>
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

async function handleListMountPoints({ repos }: RequestContext): Promise<NextResponse> {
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

    // Enrich mount points with embedded chunk count
    const enriched = mountPoints.map(mp => ({
      ...mp,
      embeddedChunkCount: embeddedCountMap.get(mp.id) || 0,
      isUploadsStore: mp.id === uploadsMountPointId,
    }));

    logger.debug('[Mount Points v1] Listed mount points', {
      count: enriched.length,
      hasUploadsStore: enriched.some(mp => mp.isUploadsStore),
    });

    return successResponse({ mountPoints: enriched });
  } catch (error) {
    logger.error('[Mount Points v1] Error fetching mount points', {}, error instanceof Error ? error : undefined);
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

async function handleSearchFiles(req: NextRequest): Promise<NextResponse> {
  const params = req.nextUrl.searchParams;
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
    const results = await searchDocumentFiles(q, { limit, mountPointIds });
    logger.debug('[Mount Points v1] Searched files by name and path', {
      queryLength: q.length,
      limit,
      mountPointIds: mountPointIds?.length ?? null,
      results: results.length,
    });
    return successResponse({ results });
  } catch (error) {
    logger.error('[Mount Points v1] Error searching files by name', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to search files');
  }
}

// ============================================================================
// Stray files (loose in the files directory, in no store)
// ============================================================================

const settleStrayFilesSchema = z.object({
  mode: z.enum(['file', 'discard']),
}).strict();

async function handleStrayFilesSurvey({ user, repos }: RequestContext): Promise<NextResponse> {
  try {
    return successResponse(await surveyStrayFiles(repos, user.id));
  } catch (error) {
    logger.error('[Mount Points v1] Error surveying stray files', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to survey stray files');
  }
}

async function handleSettleStrayFiles(req: NextRequest, { user, repos }: RequestContext): Promise<NextResponse> {
  const { mode } = settleStrayFilesSchema.parse(await req.json());
  try {
    return successResponse(await settleStrayFiles(repos, user.id, mode));
  } catch (error) {
    logger.error('[Mount Points v1] Error settling stray files', { mode }, error instanceof Error ? error : undefined);
    return serverError('Failed to settle stray files');
  }
}

// ============================================================================
// POST Handler
// ============================================================================

const semanticSearchSchema = z.object({
  query: z.string().min(1, 'Query is required'),
  mountPointIds: z.array(z.string()).optional(),
  projectId: z.string().optional(),
  pathPrefix: z.string().optional(),
  top: z.number().int().positive().max(500).optional().default(20),
  threshold: z.number().min(0).max(1).optional().default(0.5),
});

async function handleSemanticSearch(req: NextRequest, userId: string) {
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

  let embedding;
  try {
    embedding = await generateEmbeddingForUser(query, userId, undefined, { priority: 'interactive' });
  } catch (err) {
    if (err instanceof EmbeddingError) {
      logger.warn('[Mount Points v1] Embedding failed for semantic search', { userId, message: err.message });
      return NextResponse.json(
        { error: err.message, code: 'EMBEDDING_FAILED' },
        { status: 400 },
      );
    }
    throw err;
  }

  try {
    const results = await searchDocumentChunks(embedding.embedding, {
      mountPointIds,
      projectId,
      pathPrefix,
      limit: top,
      minScore: threshold,
      query,
      // Operator Document-Mode search: the human sees every document, including
      // those flagged character_read:false. The per-character retrieval paths
      // (knowledge injector, search tool, etc.) keep the default filtering.
      includeBlocked: true,
    });
    return successResponse({
      results,
      count: results.length,
      query,
      embeddingModel: embedding.model,
      embeddingDimensions: embedding.dimensions,
    });
  } catch (err) {
    if (err instanceof EmbeddingDimensionMismatchError) {
      return NextResponse.json(
        {
          error: err.message,
          code: 'EMBEDDING_DIMENSION_MISMATCH',
          queryDimensions: err.queryLength,
          storedDimensions: err.storedLength,
        },
        { status: 400 },
      );
    }
    throw err;
  }
}

export const POST = createContextHandler(async (req: NextRequest, ctx) =>
  dispatchAction(
    req,
    API['/api/v1/mount-points'].POST,
    {
      'semantic-search': () => handleSemanticSearch(req, ctx.user.id),
      'settle-stray-files': () => handleSettleStrayFiles(req, ctx),
    },
    () => handleCreateMountPoint(req)
  )
);

async function handleCreateMountPoint(req: NextRequest): Promise<NextResponse> {
  const input = createMountPointSchema.parse(await req.json());
  try {
    return created(await createStore(input));
  } catch (error) {
    return storeAdminFailure(error, 'create mount point', { name: input.name });
  }
}
