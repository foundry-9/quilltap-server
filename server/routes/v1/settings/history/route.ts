/**
 * History Settings Routes (v1)
 *
 * GET /api/v1/settings/history - Read the running history's instance-wide settings
 * PUT /api/v1/settings/history - Update them
 *
 * Instance-wide setting (`instance_settings['history']`): the connection
 * profile that drafts sweeps, closes and standing facts (`profileId`; null =
 * each chat's own main profile), the soft cap on a history's standing facts
 * in words, and how many entries an opening recap's Recent History list
 * carries. PUT merges over the stored value.
 */

import { createInstanceSettingHandlers } from '@/lib/api/instance-setting-handlers';
import { getHistorySettings, setHistorySettings, HistorySettingsSchema } from '@/lib/instance-settings';

export const { GET, PUT } = createInstanceSettingHandlers({
  label: 'history',
  get: getHistorySettings,
  set: setHistorySettings,
  schema: HistorySettingsSchema,
  logSummary: (settings) => ({
    profileId: settings.profileId ?? null,
    standingFactsCapWords: settings.standingFactsCapWords,
    recentEntries: settings.recentEntries,
  }),
});
