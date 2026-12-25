/**
 * Chats API v1 - Run Tool Choices Action
 *
 * The choices the Run Tool modal offers for a built-in tool's parameters
 * GET /api/v1/chats/[id]?action=run-tool-choices&tool=…&characterId=…&args=…
 */

import { requestUrl } from '@/lib/api/request-url';
import { runToolChoicesQuerySchema } from '@/lib/api/contract/schemas/chats';
import { badRequest, notFound, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { resolveToolFormChoices } from '@/lib/tools/operator-form/resolve';
import { resolveRunCharacter } from './run-tool';

/**
 * The choices Run Tool offers for a built-in tool's parameters — the objects a
 * character owns, the others at the table, the files in a store — resolved for
 * the character the tool would run as. Read-only; a tool with no listed
 * fields (a plugin's, say) answers an empty set.
 */
export async function handleRunToolChoices(
  req: Request,
  chatId: string,
  { user, repos }: RequestContext
): Promise<ApiResponse> {
  const query = runToolChoicesQuerySchema.safeParse(Object.fromEntries(requestUrl(req).searchParams.entries()));
  if (!query.success) return badRequest('tool is required');

  let args: Record<string, unknown> = {};
  if (query.data.args) {
    try {
      const parsed: unknown = JSON.parse(query.data.args);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    } catch {
      return badRequest('args must be a JSON object');
    }
  }

  const chat = await repos.chats.findById(chatId);
  if (!chat) return notFound('Chat');

  const participant = resolveRunCharacter(chat.participants, query.data.characterId);
  const fields = await resolveToolFormChoices(repos, chat, {
    chatId,
    userId: user.id,
    toolName: query.data.tool,
    characterId: participant?.characterId ?? null,
    args,
  });
  return successResponse({ fields });
}
