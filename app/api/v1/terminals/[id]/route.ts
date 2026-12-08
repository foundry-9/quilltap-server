/**
 * Terminals API v1 - Item Endpoint
 *
 * GET /api/v1/terminals/[id] - Get session metadata and ring buffer
 * POST /api/v1/terminals/[id]?action=kill - Terminate a session
 * POST /api/v1/terminals/[id]?action=signal - Send a signal to a session
 * POST /api/v1/terminals/[id]?action=write - Write input to a session (fallback)
 * DELETE /api/v1/terminals/[id] - Delete a session
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createContextParamsHandler } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { successResponse, badRequest, notFound, serverError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { ptyManager } from '@/lib/terminal/pty-manager';
import { getRepositories } from '@/lib/repositories/factory';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';

const terminalLogger = logger.child({ module: 'terminals-api' });

interface RouteParams extends Record<string, string> {
  id: string;
}

const signalSchema = z.object({
  signal: z.enum(['SIGINT', 'SIGTERM', 'SIGHUP']),
});

const writeSchema = z.object({
  data: z.string(),
});

/**
 * GET /api/v1/terminals/[id]
 *
 * Get session metadata and the ring buffer. If the session is no longer
 * tracked in memory (server restart, natural exit), fall back to the DB row
 * so callers can distinguish "exited" from "never existed".
 */
async function handleGetSession(
  request: NextRequest,
  context: RequestContext,
  params: RouteParams,
): Promise<NextResponse> {
  try {
    const { id } = params;

    terminalLogger.debug('[Terminals API] Getting session', { sessionId: id });

    const ptySession = ptyManager.get(id);
    if (ptySession) {
      const ringBuffer = ptyManager.getRingBuffer(id);
      return successResponse({
        session: ptySession.meta,
        ringBuffer,
      });
    }

    const repos = getRepositories();
    const row = await repos.terminalSessions.findById(id);
    if (!row) {
      return notFound('Terminal session');
    }

    const { createdAt: _c, updatedAt: _u, ...meta } = row;
    return successResponse({
      session: meta,
      ringBuffer: null,
    });
  } catch (error) {
    terminalLogger.error('[Terminals API] Error getting session', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to get terminal session');
  }
}

/**
 * POST /api/v1/terminals/[id]?action=kill
 *
 * End a session: SIGHUP, then SIGKILL if it is still running (see
 * `ptyManager.terminate`).
 */
async function handleKill(
  request: NextRequest,
  context: RequestContext,
  params: RouteParams,
): Promise<NextResponse> {
  try {
    const { id } = params;

    terminalLogger.debug('[Terminals API] Killing session', { sessionId: id });

    ptyManager.terminate(id);

    return successResponse({ ok: true });
  } catch (error) {
    terminalLogger.error('[Terminals API] Error killing session', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to kill session');
  }
}

/**
 * POST /api/v1/terminals/[id]?action=signal
 *
 * Send a custom signal to a session.
 */
async function handleSignal(
  request: NextRequest,
  context: RequestContext,
  params: RouteParams,
): Promise<NextResponse> {
  try {
    const { id } = params;
    const body = await request.json();
    const validated = signalSchema.parse(body);

    terminalLogger.debug('[Terminals API] Sending signal', {
      sessionId: id,
      signal: validated.signal,
    });

    ptyManager.kill(id, validated.signal);

    return successResponse({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return badRequest('Invalid request', error.issues);
    }
    terminalLogger.error('[Terminals API] Error sending signal', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to send signal');
  }
}

/**
 * POST /api/v1/terminals/[id]?action=write
 *
 * Write input to a session (fallback when WebSocket unavailable).
 */
async function handleWrite(
  request: NextRequest,
  context: RequestContext,
  params: RouteParams,
): Promise<NextResponse> {
  try {
    const { id } = params;
    const body = await request.json();
    const validated = writeSchema.parse(body);

    terminalLogger.debug('[Terminals API] Writing to session', {
      sessionId: id,
      dataLen: validated.data.length,
    });

    const success = ptyManager.write(id, validated.data);
    if (!success) {
      return notFound('Terminal session');
    }

    return successResponse({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return badRequest('Invalid request', error.issues);
    }
    terminalLogger.error('[Terminals API] Error writing to session', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to write to session');
  }
}

/**
 * DELETE /api/v1/terminals/[id]
 *
 * Kill and delete a session.
 */
async function handleDelete(
  request: NextRequest,
  context: RequestContext,
  params: RouteParams,
): Promise<NextResponse> {
  try {
    const { id } = params;

    terminalLogger.debug('[Terminals API] Deleting session', { sessionId: id });

    const ptySession = ptyManager.get(id);
    if (!ptySession) {
      return notFound('Terminal session');
    }

    // Kill the session — onExit will fire and post the close announcement with
    // the real exit code, then persist exit state.
    ptyManager.terminate(id);

    // Delete from database
    const repos = getRepositories();
    await repos.terminalSessions.delete(id);

    terminalLogger.info('[Terminals API] Session deleted', { sessionId: id });

    return successResponse({ ok: true });
  } catch (error) {
    terminalLogger.error('[Terminals API] Error deleting session', {}, error instanceof Error ? error : undefined);
    return serverError('Failed to delete terminal session');
  }
}

export const GET = createContextParamsHandler<RouteParams>(handleGetSession);

export const POST = createContextParamsHandler<RouteParams>(
  withActionDispatch(
    API['/api/v1/terminals/[id]'].POST,
    {
      kill: handleKill,
      signal: handleSignal,
      write: handleWrite,
    },
    async (_request, _context, _params) => badRequest('Missing or invalid action parameter'),
  ),
);

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<RouteParams>(handleDelete);
