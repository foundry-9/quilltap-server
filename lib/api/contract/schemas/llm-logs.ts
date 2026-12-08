/**
 * Query descriptions for the `/api/v1/llm-logs` routes, declared by the
 * registry (`../resources/llm-logs.ts`). Data layer: imports only `zod`.
 */
import { z } from 'zod';

/** Describes what `GET /api/v1/llm-logs` reads; the handler does not parse with it. */
export const listLlmLogsQuery = z.object({
  messageId: z.string().optional(),
  chatId: z.string().optional(),
  characterId: z.string().optional(),
  type: z.string().optional(),
  standalone: z.string().optional(),
  includeMessages: z.string().optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});
