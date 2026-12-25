/**
 * A background job as an answer shows it: the row, with the failure it
 * recorded told without any place on disk. The row keeps the handler's own
 * words, as the log does.
 */

import type { BackgroundJob } from '@/lib/schemas/job.types';
import { withoutDiskPaths } from '@/lib/public-error-text';

export function publicJob<J extends Pick<BackgroundJob, 'lastError'>>(job: J): J {
  return job.lastError ? { ...job, lastError: withoutDiskPaths(job.lastError) } : job;
}
