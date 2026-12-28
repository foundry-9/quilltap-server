/**
 * System Jobs API v1 - Individual Job Endpoint
 *
 * GET /api/v1/system/jobs/[id] - Get job details
 * DELETE /api/v1/system/jobs/[id] - Delete a job
 * POST /api/v1/system/jobs/[id]?action=pause - Pause a job
 * POST /api/v1/system/jobs/[id]?action=resume - Resume a job
 */

import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { ensureProcessorRunning } from '@/lib/background-jobs';
import { publishRealtime } from '@/lib/realtime/bus';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { WAITING } from '@/lib/schemas/job-status-sets';
import { publicJob } from '@/lib/background-jobs/public-job';
import { notFound, forbidden, badRequest, serverError, serverFailure, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { BackgroundJobResponse } from '@/lib/api/contract/responses/system';
import { API } from '@/lib/api/contract';

/**
 * GET /api/v1/system/jobs/[id] - Get detailed information about a specific job
 */
export const GET = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }: RequestContext, { id }) => {
    try {

      const job = await repos.backgroundJobs.findById(id);

      if (!job) {
        return notFound('Job');
      }

      return successResponse<BackgroundJobResponse>({ job: publicJob(job) });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logger.error('[System Jobs v1] Error in GET', { error: errorMessage });
      return serverFailure('Failed to read the job', error);
    }
  }
);

/**
 * DELETE /api/v1/system/jobs/[id] - Delete a specific job
 */
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }: RequestContext, { id }) => {
    try {

      const job = await repos.backgroundJobs.findById(id);

      if (!job) {
        return notFound('Job');
      }

      // Don't allow deleting jobs that are currently processing
      if (job.status === 'PROCESSING') {
        return badRequest('Cannot delete a job that is currently processing');
      }

      const deleted = await repos.backgroundJobs.delete(id);
      if (!deleted) {
        return serverError('Failed to delete job');
      }

      // The toolbar chips count this job (running, or failed and waiting): tell
      // them it is gone, as every other queue chokepoint does.
      publishRealtime('jobs');

      logger.info('[System Jobs v1] Job deleted', { jobId: id, type: job.type, status: job.status });
      return Response.json({ success: true });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logger.error('[System Jobs v1] Error in DELETE', { error: errorMessage });
      return serverFailure('Failed to delete the job', error);
    }
  }
);

/**
 * POST /api/v1/system/jobs/[id]?action=pause|resume
 */
export const POST = createContextParamsHandler<{ id: string }>(
  async (req: Request, ctx: RequestContext, { id }) =>
    dispatchAction(req, API['/api/v1/system/jobs/[id]'].POST, {
      pause: () => handleJobStatusChange(ctx, id, 'pause'),
      resume: () => handleJobStatusChange(ctx, id, 'resume'),
    })
);

async function handleJobStatusChange(
  { repos }: RequestContext,
  id: string,
  action: 'pause' | 'resume'
): Promise<ApiResponse> {
    try {
      const job = await repos.backgroundJobs.findById(id);

      if (!job) {
        return notFound('Job');
      }

      let updatedJob;
      if (action === 'pause') {
        if (!WAITING.includes(job.status)) {
          return badRequest(
            `Cannot pause a job with status "${job.status}". Only PENDING or FAILED jobs can be paused.`
          );
        }
        updatedJob = await repos.backgroundJobs.pause(id);
      } else {
        if (job.status !== 'PAUSED') {
          return badRequest(
            `Cannot resume a job with status "${job.status}". Only PAUSED jobs can be resumed.`
          );
        }
        updatedJob = await repos.backgroundJobs.resume(id);
        // Auto-start processor when resuming a job
        ensureProcessorRunning();
      }

      if (!updatedJob) {
        return serverError(`Failed to ${action} job`);
      }

      // A paused job leaves the chips' running and failed counts; a resumed one
      // rejoins them.
      publishRealtime('jobs');

      logger.info('[System Jobs v1] Job action completed', {
        jobId: id,
        action,
        newStatus: updatedJob.status,
      });

      return Response.json({ job: publicJob(updatedJob) });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logger.error('[System Jobs v1] Error in action', { error: errorMessage, action });
      return serverFailure(`Failed to ${action} the job`, error);
    }
}
