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
 */

import { createInstanceSettingHandlers } from '@/lib/api/instance-setting-handlers';
import {
  getChatParallelCallsSettings,
  setChatParallelCallsSettings,
  ChatParallelCallsSettingsSchema,
} from '@/lib/instance-settings';

export const { GET, PUT } = createInstanceSettingHandlers({
  label: 'chat-parallel-calls',
  get: getChatParallelCallsSettings,
  set: setChatParallelCallsSettings,
  schema: ChatParallelCallsSettingsSchema,
  logSummary: (settings) => ({ maxParallelCalls: settings.maxParallelCalls }),
});
