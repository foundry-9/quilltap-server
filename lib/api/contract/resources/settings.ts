/**
 * The `/api/v1/settings` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { instanceSettingRoute } from '../families/instance-settings';

export const settings = defineResource({
  name: 'settings',
  routes: {
    '/api/v1/settings/brahma-console': instanceSettingRoute(),
    '/api/v1/settings/calliope': instanceSettingRoute(),
    '/api/v1/settings/character-generation': instanceSettingRoute(),
    '/api/v1/settings/character-log': instanceSettingRoute(),
    '/api/v1/settings/chat': {
      GET: { default: {} },
      PUT: { default: {} },
    },
    '/api/v1/settings/chat-parallel-calls': instanceSettingRoute(),
    '/api/v1/settings/data-retention': instanceSettingRoute(),
    '/api/v1/settings/general-state': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/settings/taboo': instanceSettingRoute(),
    '/api/v1/settings/text-replacements': {
      GET: { default: {} },
      POST: { default: {}, actions: { 'bulk-replace': {} } },
    },
    '/api/v1/settings/text-replacements/[id]': {
      PATCH: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/settings/web-search': instanceSettingRoute(),
  },
});
