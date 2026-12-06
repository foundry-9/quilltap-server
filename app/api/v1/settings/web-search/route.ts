/**
 * Web Search Settings Routes (v1)
 *
 * GET /api/v1/settings/web-search - Read the instance-wide search provider choice
 * PUT /api/v1/settings/web-search - Update it
 *
 * Instance-wide setting (`instance_settings['webSearch']`): which search
 * provider the `search_web` tool runs on when neither the chat nor its project
 * names one. `providerName: null` is automatic. Resolved only by
 * `resolveSearchProvider` (#433).
 *
 * Both answers also carry `providers`: every registered search provider, its
 * display name and whether it can run (it needs no API key, or has an active
 * one). The Settings card, the project page and the chat sidebar all offer
 * the ready ones from this list. Read-only; never stored.
 */

import { createInstanceSettingHandlers } from '@/lib/api/instance-setting-handlers';
import {
  getWebSearchSettings,
  setWebSearchSettings,
  WebSearchSettingsSchema,
} from '@/lib/instance-settings';
import { listWebSearchProviders } from '@/lib/tools/handlers/web-search-handler';
import { InstalledSearchProviderNameSchema } from '@/lib/tools/web-search-provider-name';

/**
 * The stored shape, with the name checked against the installed providers on
 * write (400 for a name no plugin answers to). `null` (automatic) is always
 * accepted, so a choice whose plugin was since removed can be cleared.
 */
const WebSearchSettingsWriteSchema = WebSearchSettingsSchema.extend({
  providerName: InstalledSearchProviderNameSchema.nullable().optional(),
});

export const { GET, PUT } = createInstanceSettingHandlers({
  label: 'web-search',
  get: getWebSearchSettings,
  set: setWebSearchSettings,
  schema: WebSearchSettingsWriteSchema,
  logSummary: (settings) => ({ providerName: settings.providerName ?? null }),
  extras: async ({ user }) => ({ providers: await listWebSearchProviders(user.id) }),
});
