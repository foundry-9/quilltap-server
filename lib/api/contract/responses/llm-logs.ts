/**
 * What the LLM-log routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { LLMLog } from '@/lib/schemas/types';

/** `GET /api/v1/llm-logs`: one page of logs for the scope the query names. */
export interface LLMLogListResponse {
  logs: LLMLog[];
  /** Logs on this page. */
  count: number;
  /** Logs in the scope, across every page. */
  total: number;
  limit: number;
  offset: number;
}
