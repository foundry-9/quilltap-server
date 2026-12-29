/**
 * Autonomous Rooms System Listing (4.6 Private Character Rooms)
 *
 * GET /api/v1/system/autonomous-rooms
 *   - List every autonomous room owned by the authenticated user, with
 *     enough context for the Settings → System management surface to
 *     render runState badges, last/next run, budgets-consumed, and route
 *     into the transcript on demand.
 */

import {
  createContextHandler,
  type RequestContext,
} from '@/lib/api/middleware';
import { successResponse, serverError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import type { AutonomousRoomListResponse, AutonomousRoomRow } from '@/lib/api/contract/responses/system';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

const HANDLER = 'api.v1.system.autonomous-rooms';

export const GET = createContextHandler(
  async (_req: Request, ctx: RequestContext) => {
    try {
      const userChats = await ctx.repos.chats.findAll();
      const autonomousChats = userChats.filter((c) => c.chatType === 'autonomous');

      const projectIds = Array.from(
        new Set(
          autonomousChats
            .map((c) => (c as unknown as Record<string, unknown>).projectId)
            .filter((v): v is string => typeof v === 'string' && v.length > 0),
        ),
      );
      const projectNameById = new Map<string, string>();
      for (const projectId of projectIds) {
        const project = await readOr(null, () => ctx.repos.projects.findById(projectId), 'the rooms are listed without the name of a project');
        if (project) projectNameById.set(projectId, project.name);
      }

      const rooms = autonomousChats.map((c): AutonomousRoomRow => {
        const cAny = c as unknown as Record<string, unknown>;
        const projectId =
          typeof cAny.projectId === 'string' && cAny.projectId.length > 0
            ? (cAny.projectId as string)
            : null;
        return {
          id: c.id,
          title: c.title,
          projectId,
          projectName: projectId ? projectNameById.get(projectId) ?? null : null,
          participants: c.participants.map((p) => ({
            id: p.id,
            type: p.type,
            characterId: p.characterId ?? null,
            status: p.status,
          })),
          runState: c.runState ?? null,
          runStateMessage: c.runStateMessage ?? null,
          currentRunId: c.currentRunId ?? null,
          runStartedAt: c.runStartedAt ?? null,
          runEndedAt: c.runEndedAt ?? null,
          runPausedAt: c.runPausedAt ?? null,
          runPausedAccumMs: c.runPausedAccumMs ?? 0,
          runTurnsConsumed: c.runTurnsConsumed ?? 0,
          runTokensConsumed: c.runTokensConsumed ?? 0,
          runSpendUSD: c.runSpendUSD ?? 0,
          scheduleCron: c.scheduleCron ?? null,
          scheduleNextRunAt: c.scheduleNextRunAt ?? null,
          scheduleLastRunAt: c.scheduleLastRunAt ?? null,
          scheduleFreshnessWindowMs: c.scheduleFreshnessWindowMs ?? null,
          budgetMaxTurns: c.budgetMaxTurns ?? null,
          budgetMaxTokens: c.budgetMaxTokens ?? null,
          budgetMaxWallClockMs: c.budgetMaxWallClockMs ?? null,
          budgetEstimatedSpendCapUSD: c.budgetEstimatedSpendCapUSD ?? null,
          runDestructiveToolsAllowed: c.runDestructiveToolsAllowed ?? 0,
          runVisibility: c.runVisibility ?? null,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        };
      });
      // Stable sort: running first, then idle/paused/budgetExhausted, then
      // stopped/error; within each band, most recently updated first.
      const stateOrder: Record<string, number> = {
        running: 0,
        idle: 1,
        paused: 2,
        budgetExhausted: 3,
        stopped: 4,
        error: 5,
      };
      rooms.sort((a, b) => {
        const aOrder = stateOrder[a.runState as string] ?? 99;
        const bOrder = stateOrder[b.runState as string] ?? 99;
        if (aOrder !== bOrder) return aOrder - bOrder;
        return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
      });
      return successResponse<AutonomousRoomListResponse>({ rooms });
    } catch (error) {
      logger.error('Failed to list autonomous rooms', {
        context: HANDLER,
        error: getErrorMessage(error),
      }, toError(error));
      return serverError('Failed to list autonomous rooms');
    }
  },
);
