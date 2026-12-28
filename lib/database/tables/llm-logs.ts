/**
 * The LLM logs, in a database of their own.
 *
 * @module lib/database/tables/llm-logs
 */

import { LLMLogSchema } from '@/lib/schemas/llm-log.types';
import { LogEntrySchema } from '@/lib/schemas/log-entry.types';
import { defineTable } from './define-table';

export const llmLogs = defineTable({
  name: 'llm_logs',
  database: 'llmLogs',
  schema: LLMLogSchema,
  compressed: ['request', 'response'],
  extraColumns: ['userId'],
});

export const logEntries = defineTable({
  name: 'log_entries',
  database: 'llmLogs',
  schema: LogEntrySchema,
});

export const LLM_LOG_TABLES = [
  llmLogs,
  logEntries,
] as const;
