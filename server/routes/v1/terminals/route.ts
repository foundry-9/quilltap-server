/**
 * Terminals API v1 - Collection Endpoint
 *
 * POST /api/v1/terminals - Spawn a new terminal session
 * GET /api/v1/terminals?chatId=<id> - List a chat's stored sessions, each with `live`
 */

import { requestUrl } from '@/lib/api/request-url';
import { z } from 'zod';
import { createContextHandler } from '@/lib/api/middleware';
import { successResponse, badRequest, serverError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { ptyManager } from '@/lib/terminal/pty-manager';
import { postArielSessionOpenedAnnouncement } from '@/lib/services/ariel-notifications';
import { getRepositories } from '@/lib/repositories/factory';
import { spawnTerminalSchema } from '@/lib/api/contract/schemas/terminals';
import { toError } from '@/lib/error-utils';

const terminalLogger = logger.child({ module: 'terminals-api' });

/**
 * POST /api/v1/terminals
 *
 * Spawn a new terminal session and post an announcement to the chat.
 */
export const POST = createContextHandler(async (request: Request) => {
  try {
    const body = await request.json();
    const validated = spawnTerminalSchema.parse(body);

    terminalLogger.debug('[Terminals API] Spawning session', {
      chatId: validated.chatId,
      shell: validated.shell,
      hasLabel: Boolean(validated.label),
    });

    const session = await ptyManager.spawn({
      chatId: validated.chatId,
      label: validated.label ?? undefined,
      shell: validated.shell,
      cwd: validated.cwd,
      cols: validated.cols,
      rows: validated.rows,
    });

    // Post announcement
    await postArielSessionOpenedAnnouncement({
      chatId: validated.chatId,
      sessionId: session.id,
      label: session.label,
      shell: session.shell,
      cwd: session.cwd,
    });

    terminalLogger.info('[Terminals API] Session spawned', {
      sessionId: session.id,
      chatId: validated.chatId,
    });

    return successResponse({ session }, 201);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return badRequest('Invalid request', error.issues);
    }
    terminalLogger.error('[Terminals API] Error spawning session', {}, toError(error));
    return serverError('Failed to spawn terminal');
  }
});

/**
 * GET /api/v1/terminals?chatId=<id>
 *
 * List a chat's stored terminal sessions (newest first), each with `live`:
 * true while this server's PTY manager is running it (#559). A stored row
 * whose `exitedAt` is still null but which is not live is a shell that died
 * with an earlier server process.
 *
 * Every live session has a stored row: `ptyManager.spawn` writes the row
 * before it adds the session to its map (and fails the spawn if the write
 * fails). The one live session without a row is one whose DELETE has removed
 * the row while its shell is still exiting; it is deliberately not listed.
 */
export const GET = createContextHandler(async (request: Request) => {
  try {
    const chatId = requestUrl(request).searchParams.get('chatId');

    if (!chatId) {
      return badRequest('Missing required query parameter: chatId');
    }

    terminalLogger.debug('[Terminals API] Listing sessions', { chatId });

    const repos = getRepositories();
    const stored = await repos.terminalSessions.findByChatId(chatId);
    const sessions = stored.map((session) => ({ ...session, live: isSessionLive(session.id) }));

    terminalLogger.debug('[Terminals API] Sessions listed', {
      chatId,
      storedCount: stored.length,
      liveCount: sessions.filter((s) => s.live).length,
    });

    return successResponse({ sessions });
  } catch (error) {
    terminalLogger.error('[Terminals API] Error listing sessions', {}, toError(error));
    return serverError('Failed to list terminals');
  }
});

/** Whether this server is running the session now: in the PTY map and not exited. */
function isSessionLive(sessionId: string): boolean {
  const session = ptyManager.get(sessionId);
  return session !== undefined && session.meta.exitedAt === null;
}
