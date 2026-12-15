/**
 * The history actions a project and a group share, bound to an owner by the
 * two routes' handlers:
 *
 * - `GET ?action=history` — the history with the filings that want attention.
 * - `PUT ?action=history` — start it, or change its sweep.
 * - `POST ?action=history-sweep` — **Sweep now**.
 * - `POST ?action=history-filing` — mark an entry reviewed, delete it, clear a
 *   gone one, or accept or discard a standing-facts proposal.
 */

import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, successResponse } from '@/lib/api/responses';
import { historyFilingActionSchema, updateHistorySchema } from '@/lib/api/contract/schemas/history';
import {
  HistoryActionError,
  clearGoneEntry,
  deleteEntry,
  filingOfOwner,
  markEntryReviewed,
  readHistoryView,
  startHistory,
  sweepHistoryNow,
  updateHistorySweep,
} from '@/lib/history/manage';
import { acceptStandingProposal, discardStandingProposal } from '@/lib/history/standing';
import { publishRealtime } from '@/lib/realtime/bus';
import { logger } from '@/lib/logger';

type OwnerKind = 'project' | 'group';

function refusal(error: unknown): NextResponse | null {
  if (error instanceof HistoryActionError) return errorResponse(error.message, error.status);
  return null;
}

export async function handleGetHistory(ownerKind: OwnerKind, ownerId: string): Promise<NextResponse> {
  try {
    return successResponse(await readHistoryView(ownerKind, ownerId));
  } catch (error) {
    const answer = refusal(error);
    if (answer) return answer;
    throw error;
  }
}

export async function handlePutHistory(req: NextRequest, ownerKind: OwnerKind, ownerId: string): Promise<NextResponse> {
  const body = updateHistorySchema.parse(await req.json());
  try {
    const { start, ...patch } = body;
    if (start) await startHistory(ownerKind, ownerId, { sweepEnabled: patch.sweepEnabled ?? true });
    if (Object.values(patch).some(v => v !== undefined)) await updateHistorySweep(ownerKind, ownerId, patch);
    logger.debug('[History] PUT history', { ownerKind, ownerId, start: !!body.start });
    return successResponse(await readHistoryView(ownerKind, ownerId));
  } catch (error) {
    const answer = refusal(error);
    if (answer) return answer;
    throw error;
  }
}

export async function handleHistorySweepNow(ownerKind: OwnerKind, ownerId: string): Promise<NextResponse> {
  try {
    const result = await sweepHistoryNow(ownerKind, ownerId);
    return successResponse(result);
  } catch (error) {
    const answer = refusal(error);
    if (answer) return answer;
    throw error;
  }
}

export async function handleHistoryFiling(req: NextRequest, ownerKind: OwnerKind, ownerId: string): Promise<NextResponse> {
  const body = historyFilingActionSchema.parse(await req.json());
  try {
    switch (body.op) {
      case 'mark-reviewed':
        await markEntryReviewed(ownerKind, ownerId, body.filingId);
        return successResponse({ ok: true });
      case 'delete':
        return successResponse({ ok: true, outcome: await deleteEntry(ownerKind, ownerId, body.filingId) });
      case 'clear':
        await clearGoneEntry(ownerKind, ownerId, body.filingId);
        return successResponse({ ok: true });
      case 'accept': {
        await filingOfOwner(ownerKind, ownerId, body.filingId);
        const outcome = await acceptStandingProposal(body.filingId, body.text ?? null);
        publishRealtime('histories');
        if (outcome.status === 'failed') return errorResponse(outcome.reason, 409);
        return successResponse({ ok: outcome.status === 'accepted', outcome: outcome.status });
      }
      case 'discard': {
        await filingOfOwner(ownerKind, ownerId, body.filingId);
        const discarded = await discardStandingProposal(body.filingId);
        publishRealtime('histories');
        if (!discarded) return errorResponse('There is no pending proposal to discard.', 404);
        return successResponse({ ok: true });
      }
    }
  } catch (error) {
    const answer = refusal(error);
    if (answer) return answer;
    throw error;
  }
}
