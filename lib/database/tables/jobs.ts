/**
 * The background job queue.
 *
 * @module lib/database/tables/jobs
 */

import { BackgroundJobSchema } from '@/lib/schemas/job.types';
import { defineTable } from './define-table';

export const backgroundJobs = defineTable({
  name: 'background_jobs',
  database: 'main',
  schema: BackgroundJobSchema,
  extraColumns: ['userId'],
});

export const JOB_TABLES = [
  backgroundJobs,
] as const;
