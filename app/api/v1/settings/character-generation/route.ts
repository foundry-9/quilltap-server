/**
 * Character Generation Settings Routes (v1)
 *
 * GET /api/v1/settings/character-generation - Read the parallel-call cap
 * PUT /api/v1/settings/character-generation - Update the parallel-call cap
 *
 * Instance-wide setting (`instance_settings['characterGeneration']`), not a
 * `chat_settings` column. Read at the start of each Refine from Memories and
 * Instructions run (`lib/services/character-optimizer.service.ts`) and each
 * Summon From Lore run (`lib/services/ai-import.service.ts`) to decide how
 * many of the run's independent model calls are in flight together.
 */

import { createInstanceSettingHandlers } from '@/lib/api/instance-setting-handlers';
import {
  getCharacterGenerationSettings,
  setCharacterGenerationSettings,
  CharacterGenerationSettingsSchema,
} from '@/lib/instance-settings';

export const { GET, PUT } = createInstanceSettingHandlers({
  label: 'character-generation',
  get: getCharacterGenerationSettings,
  set: setCharacterGenerationSettings,
  schema: CharacterGenerationSettingsSchema,
  logSummary: (settings) => ({ maxParallelCalls: settings.maxParallelCalls }),
});
