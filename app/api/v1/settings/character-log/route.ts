/**
 * Character Log Settings Routes (v1)
 *
 * GET /api/v1/settings/character-log - Read how long the characters' Log keeps its lines
 * PUT /api/v1/settings/character-log - Update the Log's retention
 *
 * Instance-wide setting (`instance_settings['characterLog']`), not a
 * `chat_settings` column. `retentionDays: 0` (the default) keeps every line.
 * Read daily by the cleanup scheduler (`lib/background-jobs/scheduled-cleanup.ts`),
 * which prunes the Log on it whether or not LLM logging is on.
 */

import { createInstanceSettingHandlers } from '@/lib/api/instance-setting-handlers';
import {
  getCharacterLogSettings,
  setCharacterLogSettings,
  CharacterLogSettingsSchema,
} from '@/lib/instance-settings';

export const { GET, PUT } = createInstanceSettingHandlers({
  label: 'character-log',
  get: getCharacterLogSettings,
  set: setCharacterLogSettings,
  schema: CharacterLogSettingsSchema,
  logSummary: (settings) => ({ retentionDays: settings.retentionDays }),
});
