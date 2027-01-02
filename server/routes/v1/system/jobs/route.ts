/**
 * System Jobs API v1 - Collection Endpoint
 *
 * GET /api/v1/system/jobs - Get queue statistics and recent jobs
 * POST /api/v1/system/jobs - Start a background job of a listed type by hand
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { getQueueStats, getActiveCountsByType, getActivitySnapshot, enqueueOperatorJob, ensureProcessorRunning, getProcessorStatus } from '@/lib/background-jobs';
import { OPERATOR_JOB_PAYLOAD_SCHEMAS, OPERATOR_JOB_TYPES, isOperatorJobType } from '@/lib/schemas/job.types';
import { readDefaultEmbeddingProfile, NOT_DEFAULT_PROFILE_MESSAGE } from '@/lib/embedding/default-profile';
import { isEmbeddingProfileReady } from '@/lib/embedding/profile-readiness';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicJob } from '@/lib/background-jobs/public-job';
import { badRequest, created, serverFailure } from '@/lib/api/responses';
import { z } from 'zod';

/**
 * GET /api/v1/system/jobs - Get queue statistics and optionally recent jobs
 *
 * Query params:
 * - includeJobs: 'true' to include recent jobs
 * - includeByType: 'true' to include the per-job-type active breakdown
 * - chatId: Filter pending jobs for a specific chat
 *
 * `activeByKind` is always present and is what the toolbar chips poll: it
 * merges active job rows with the non-job work registered in the activity
 * registry, grouped by activity kind. `failedByKind` beside it counts the
 * jobs of each kind that failed and wait to be retried (FAILED, attempts
 * left; not DEAD, not HELD), which a chip shows as its failure state. The
 * per-type breakdown costs a full read of every active row, so it is opt-in
 * via `includeByType`.
 */
export const GET = createContextHandler(async (req: Request, { repos }: RequestContext) => {
  try {
    const { searchParams } = requestUrl(req);
    const includeJobs = searchParams.get('includeJobs') === 'true';
    const includeByType = searchParams.get('includeByType') === 'true' || includeJobs;
    const chatId = searchParams.get('chatId');

    // A read only reads: the processor is started at boot and by every
    // enqueue, never by this poll (which also used to undo an operator's
    // "stop" from the tasks queue).

    // Get stats
    const stats = await getQueueStats();
    const { active: activeByKind, started: startedByKind, failed: failedByKind } = await getActivitySnapshot();
    const processorStatus = getProcessorStatus();

    logger.debug('[System Jobs v1] Read the activity snapshot', {
      includeJobs,
      includeByType,
      activeByKind,
      failedByKind,
    });

    const response: Record<string, unknown> = {
      stats,
      activeByKind,
      startedByKind,
      failedByKind,
      processor: processorStatus,
    };

    // Per-type breakdown reads every active row, so it stays opt-in.
    if (includeByType) {
      response.activeByType = await getActiveCountsByType();
    }

    // Optionally include recent jobs
    if (includeJobs) {
      // The 50 most recent.
      response.jobs = (await repos.backgroundJobs.findWindow(undefined, { limit: 50 })).map(publicJob);
    }

    // If chatId specified, get pending jobs for that chat
    if (chatId) {
      const pendingJobs = await repos.backgroundJobs.findPendingForChat(chatId);
      response.pendingForChat = pendingJobs.map(publicJob);
    }

    return Response.json(response);
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    logger.error('[System Jobs v1] Error in GET', { error: errorMessage });
    return serverFailure('Failed to read the background jobs', error);
  }
});

/**
 * The POST envelope. `type` is read as a string so an unlisted type gets the
 * 400 below, which names the types this route starts; the payload is then
 * parsed by that type's own schema (`OPERATOR_JOB_PAYLOAD_SCHEMAS`,
 * `lib/schemas/job.types.ts`), where a failure is the middleware's 400.
 */
const CreateJobSchema = z
  .object({
    type: z.string({ error: 'type is required' }),
    payload: z.record(z.string(), z.unknown(), { error: 'Payload is required and must be an object' }),
    maxAttempts: z.number().int().min(1).max(20).optional(),
  })
  .strict();

/**
 * POST /api/v1/system/jobs - Start a background job by hand
 *
 * An operator tool. Only the job types in `OPERATOR_JOB_TYPES` start here;
 * any other type is a 400 that lists them.
 *
 * Body: {
 *   type: one of OPERATOR_JOB_TYPES,
 *   payload: object, parsed by the type's schema,
 *   maxAttempts?: integer 1–20
 * }
 *
 * Each type runs in its own lane (`lib/background-jobs/job-lanes.ts`); the
 * body cannot name one, so a job started here never jumps ahead of a chat
 * turn's work (#612). The strict body makes a `lane` key a 400.
 */
export const POST = createContextHandler(async (req: Request, { repos }: RequestContext) => {
  // A malformed body is the middleware's 400.
  const { type, payload, maxAttempts } = CreateJobSchema.parse(await req.json());

  if (!isOperatorJobType(type)) {
    logger.debug('[System Jobs v1] Refused a job type that is not started by hand', {
      type,
      startableTypes: OPERATOR_JOB_TYPES,
    });
    return badRequest(
      `Job type "${type}" cannot be started here. This route starts: ${OPERATOR_JOB_TYPES.join(', ')}.`,
      { startableTypes: OPERATOR_JOB_TYPES },
    );
  }

  // A payload that fails its type's schema throws a ZodError: the middleware's 400.
  const parsed = OPERATOR_JOB_PAYLOAD_SCHEMAS[type].parse(payload);

  // The handler would end without doing anything; say so here instead.
  if (
    (type === 'EMBEDDING_REINDEX_ALL' || type === 'EMBEDDING_REAPPLY_PROFILE')
    && 'profileId' in parsed
  ) {
    const profile = await readDefaultEmbeddingProfile();
    if (profile?.id !== parsed.profileId) {
      logger.debug('[System Jobs v1] Refused: not the default embedding profile', { type, profileId: parsed.profileId });
      return badRequest(NOT_DEFAULT_PROFILE_MESSAGE);
    }
    // A re-embed for a profile with no vocabulary clears the help pages' vectors and makes none (L102).
    // At scope `mismatched-dim` it clears nothing, but it could embed nothing either.
    if (type === 'EMBEDDING_REINDEX_ALL' && !(await withStrictRepositoryFailures(() => isEmbeddingProfileReady(profile, repos)))) {
      logger.debug('[System Jobs v1] Refused: the built-in profile has no vocabulary', { type, profileId: profile.id });
      return badRequest(
        'This built-in embedding profile has no vocabulary yet, so nothing can be embedded with it. Start EMBEDDING_REFIT, which re-embeds everything when it ends.',
      );
    }
  }

  logger.info('[System Jobs v1] Creating job', { type, lane: 'by job type' });

  ensureProcessorRunning();

  const jobId = await enqueueOperatorJob(type, parsed, { maxAttempts });

  logger.debug('[System Jobs v1] Job created', { type, jobId });

  return created({ jobId, message: 'Job created successfully' });
});
