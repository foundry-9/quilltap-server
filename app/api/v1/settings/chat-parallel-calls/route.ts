/**
 * Chat Parallel Calls Settings Routes (v1)
 *
 * GET /api/v1/settings/chat-parallel-calls - Read the parallel-call cap
 * PUT /api/v1/settings/chat-parallel-calls - Update the parallel-call cap
 *
 * Instance-wide setting (`instance_settings['chatParallelCalls']`), not a
 * `chat_settings` column. Read once per unit of work: a response's tool batch
 * (`processToolCalls`), a memory extraction (`buildExtractionContext`) and the
 * work after a context-summary fold. Separate from
 * `/api/v1/settings/character-generation`, which paces the character
 * generators' batches.
 *
 * Both answers also carry `backgroundRoute`: the background model a chat on
 * the default connection profile would use, and whether it is local, so the
 * card can warn when more than one call at a time goes to a local server
 * (#435). Read-only; never stored.
 */

import { createInstanceSettingHandlers } from '@/lib/api/instance-setting-handlers';
import {
  getChatParallelCallsSettings,
  setChatParallelCallsSettings,
  ChatParallelCallsSettingsSchema,
} from '@/lib/instance-settings';
import { resolveDefaultBackgroundRoute } from '@/lib/llm/local-parallel-calls';

export const { GET, PUT } = createInstanceSettingHandlers({
  label: 'chat-parallel-calls',
  get: getChatParallelCallsSettings,
  set: setChatParallelCallsSettings,
  schema: ChatParallelCallsSettingsSchema,
  logSummary: (settings) => ({ maxParallelCalls: settings.maxParallelCalls }),
  extras: async ({ user }) => ({ backgroundRoute: await resolveDefaultBackgroundRoute(user.id) }),
});
