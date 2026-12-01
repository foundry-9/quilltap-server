/**
 * System Agent Runs API v1
 *
 * GET /api/v1/system/agent-runs?scope=<chatId | workbench>
 *
 * The tool loops with no stream of their own that are under way in one scope —
 * a Carina answerer, Brahma consulted inline, a custom tool's researched
 * consult — each with its tool calls so far and the reasoning of its current
 * model call. Read-only, from memory (`lib/agent-runs/registry.ts`); the
 * `agentRuns` realtime topic says when to read again.
 *
 * Deliberately unlogged: a watching tab reads this several times a second
 * while a run is under way. The registry logs each run's opening and end.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler } from '@/lib/api/middleware';
import { badRequest } from '@/lib/api/responses';
import { listAgentRuns } from '@/lib/agent-runs/registry';
import type { AgentRunsResponse } from '@/lib/agent-runs/types';

export const GET = createContextHandler(async (req: NextRequest) => {
  const scope = req.nextUrl.searchParams.get('scope')?.trim();
  if (!scope) {
    return badRequest('A scope is required: a chat id, or "workbench".');
  }

  const body: AgentRunsResponse = { runs: listAgentRuns(scope) };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
});
