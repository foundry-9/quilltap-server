/**
 * System Tools — The Almanack (the system report): generate, progress, list,
 * get and delete.
 *
 * Served by `server/routes/v1/system/tools/route.ts`:
 *   POST ?action=capabilities-report-generate  - generate and save a new Almanack
 *   GET  ?action=capabilities-report-progress  - live phase progress (SSE)
 *   GET  ?action=capabilities-report-list      - list saved Almanacks
 *   GET  ?action=capabilities-report-get       - one Almanack (JSON, or `download=true`)
 *   POST ?action=capabilities-report-delete    - delete one Almanack
 *
 * The `capabilities-report-*` action names are deliberately unchanged: The
 * Almanack is the feature's name, not the route's, and renaming the actions
 * would break saved links and bookmarks to buy nothing.
 */

import { requestUrl } from '@/lib/api/request-url';
import { z } from 'zod';
import type { RequestContext } from '@/lib/api/middleware';
import { buildContentDisposition } from '@/lib/api/content-disposition';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { badRequest, notFound, serverError, successResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { generateAndSaveAlmanack } from '@/lib/tools/almanack';
import { runStoppable } from '@/lib/process/stoppable-runs';
import type { CoreProgressEvent } from '@/lib/progress/operation-progress';
import { operationProgressSseResponse } from '@/lib/progress/operation-progress-sse';
import { getUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { findStoredFilesByLinkIds, storedFileNameOf, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { toError } from '@/lib/error-utils';

/**
 * The saved Almanacks: the links in Quilltap Uploads whose meta says they are
 * a system document (`category` DOCUMENT, `source` SYSTEM: only the Almanack
 * writes that), newest first, each addressed by its link id (refactor 4.17
 * Phase 8 part 2; a report has no `files` row from then on, and the reports
 * saved before it have the same meta from the 4.18 backfill). A copy filed in
 * another store is that store's file, not a saved report.
 */
async function findSavedReports(repos: RequestContext['repos']): Promise<StoredFileRecord[]> {
  const uploads = await getUserUploadsStore();
  if (!uploads) {
    logger.debug('[System Tools v1] No Quilltap Uploads store; no saved Almanacks');
    return [];
  }
  const metas = (await repos.docMountLinkMeta.findInMountPoints([uploads.mountPointId]))
    .filter(({ meta }) => meta.category === 'DOCUMENT' && meta.source === 'SYSTEM');
  const records = await findStoredFilesByLinkIds(metas.map(({ meta }) => meta.linkId), repos);
  records.sort((a, b) => new Date(b.link.createdAt).getTime() - new Date(a.link.createdAt).getTime());
  logger.debug('[System Tools v1] Read the saved Almanacks', { mountPointId: uploads.mountPointId, count: records.length });
  return records;
}

/** One saved Almanack by its id (its link id), or null. */
async function findSavedReport(reportId: string, repos: RequestContext['repos']): Promise<StoredFileRecord | null> {
  return (await findSavedReports(repos)).find((record) => record.linkId === reportId) ?? null;
}

// ============================================================================
// Schemas
// ============================================================================

/**
 * POST ?action=capabilities-report-generate body. Optional as a whole — the
 * card only sends one when it is watching — but a body that is sent must
 * match.
 */
export const almanackGenerateBodySchema = z.object({
  progressId: z.uuid().optional(),
});

/** POST ?action=capabilities-report-delete body. */
export const almanackDeleteBodySchema = z.object({
  reportId: z.string({ error: 'Missing reportId' }).min(1, 'Missing reportId'),
});

// ============================================================================
// Handlers
// ============================================================================

/**
 * The Almanack progress side-channel: `GET ?action=capabilities-report-progress&id=<progressId>`.
 *
 * The generate POST must keep returning JSON (the card reads the rendered
 * report straight out of the body), so phase progress travels separately on the
 * shared operation-progress bus, keyed by a client-supplied correlation id.
 *
 * The bus buffers per id, which is what lets the card be collapsed and reopened
 * mid-run and still re-attach: the new reader replays the backlog, including a
 * terminal `done`/`error` if the run already finished.
 */
export async function handleCapabilitiesReportProgress(req: Request, context: RequestContext) {
  const id = requestUrl(req).searchParams.get('id');
  if (!id) {
    return badRequest('Missing progress id');
  }

  logger.debug('[System Tools v1] Attaching Almanack progress reader', {
    userId: context.user.id,
    progressId: id,
  });

  return operationProgressSseResponse<CoreProgressEvent>(id, req);
}

export async function handleCapabilitiesReportGenerate(req: Request, context: RequestContext) {
  const { user, repos } = context;

  // Optional correlation id for the progress side-channel. Mirrors the
  // chat-creation flow; absent means the run is simply untracked.
  const text = await req.text().catch(() => '');
  let rawBody: unknown = {};
  if (text.trim()) {
    try {
      rawBody = JSON.parse(text);
    } catch {
      return badRequest('Invalid JSON body');
    }
  }
  const progressId = almanackGenerateBodySchema.parse(rawBody ?? {}).progressId ?? null;

  try {
    logger.info('[System Tools v1] Generating Almanack', { userId: user.id, tracked: !!progressId });

    const result = await runStoppable('almanack-report', () => generateAndSaveAlmanack(user.id, {
      progressId,
      // The report is its link (refactor 4.17 Phase 8 part 2): its meta was
      // written with its bytes, and its link id is what list, get and delete
      // key off, so it is what comes back as `reportId`.
      persist: async ({ mountLinkId }) => {
        logger.debug('[System Tools v1] Almanack filed as its link', { userId: user.id, linkId: mountLinkId });
        return mountLinkId;
      },
    }));

    logger.info('[System Tools v1] Almanack generated successfully', {
      userId: user.id,
      reportId: result.reportId,
      filename: result.filename,
      size: result.size,
    });

    return successResponse({
      success: true,
      reportId: result.reportId,
      filename: result.filename,
      storageKey: result.storageKey,
      size: result.size,
      content: result.content,
    });
  } catch (error) {
    const refused = storeRefusalResponse(error, 'save the Almanack', { userId: user.id });
    if (refused) return refused;
    logger.error(
      '[System Tools v1] Failed to generate Almanack',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to generate report');
  }
}

export async function handleCapabilitiesReportList(_req: Request, context: RequestContext) {
  const { user, repos } = context;

  try {
    logger.info('[System Tools v1] Listing capabilities reports', { userId: user.id });

    const reports = (await findSavedReports(repos)).map(({ linkId, link }) => ({
      id: linkId,
      filename: storedFileNameOf(link),
      storageKey: link.relativePath,
      createdAt: link.createdAt,
      size: link.fileSizeBytes || 0,
    }));

    logger.info('[System Tools v1] Listed capabilities reports', {
      userId: user.id,
      count: reports.length,
    });

    return successResponse({ reports });
  } catch (error) {
    logger.error(
      '[System Tools v1] Failed to list capabilities reports',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to list reports');
  }
}

export async function handleCapabilitiesReportGet(req: Request, context: RequestContext) {
  const { user, repos } = context;

  try {
    const { searchParams } = requestUrl(req);
    const reportId = searchParams.get('reportId');
    const download = searchParams.get('download') === 'true';

    if (!reportId) {
      return badRequest('Missing reportId parameter');
    }

    logger.info('[System Tools v1] Getting capabilities report', { userId: user.id, reportId });

    const report = await findSavedReport(reportId, repos);
    if (!report) {
      return notFound('Report');
    }

    const bytes = await readStoredFileBytes(report.link);
    if (!bytes) {
      logger.warn('[System Tools v1] Saved Almanack has no readable bytes', { reportId });
      return notFound('Report');
    }
    const buffer = bytes.bytes;
    const content = buffer.toString('utf-8');
    const filename = storedFileNameOf(report.link);

    logger.info('[System Tools v1] Retrieved capabilities report', {
      userId: user.id,
      reportId,
      size: buffer.length,
    });

    if (download) {
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown',
          'Content-Disposition': buildContentDisposition(filename, 'attachment'),
          'Content-Length': String(buffer.length),
        },
      });
    }

    return successResponse({
      reportId,
      filename,
      content,
      size: buffer.length,
    });
  } catch (error) {
    logger.error(
      '[System Tools v1] Failed to get capabilities report',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to get report');
  }
}

export async function handleCapabilitiesReportDelete(req: Request, context: RequestContext) {
  const { user, repos } = context;

  try {
    const { reportId } = almanackDeleteBodySchema.parse(await req.json());

    logger.info('[System Tools v1] Deleting capabilities report', { userId: user.id, reportId });

    const report = await findSavedReport(reportId, repos);
    if (!report) {
      return notFound('Report');
    }

    // Through the one delete door: the link goes (its meta with it, and any
    // `files` row from before 4.18 that describes it). A report is deleted
    // whatever uses it, as it always was; `dissociate` takes it out of any
    // message that attached it first.
    const result = await deleteStoredFile(report.linkId, { dissociate: true, watchRemoval: closingOpenDocuments(repos) }, repos);
    if (result.status !== 'deleted') {
      logger.debug('[System Tools v1] Almanack was not deleted', { reportId, status: result.status });
      return notFound('Report');
    }

    logger.info('[System Tools v1] Deleted capabilities report', { userId: user.id, reportId });

    return successResponse({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) throw error;
    logger.error(
      '[System Tools v1] Failed to delete capabilities report',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to delete report');
  }
}
