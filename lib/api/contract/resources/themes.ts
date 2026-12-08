/**
 * The `/api/v1/themes` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const themes = defineResource({
  name: 'themes',
  routes: {
    '/api/v1/themes': {
      GET: { default: {}, actions: { registry: {}, 'registry-sources': {}, updates: {} } },
      POST: { actions: { install: {}, 'install-from-url': {}, 'add-source': {}, 'remove-source': {}, refresh: {}, 'install-registry': {} } },
    },
    '/api/v1/themes/[themeId]': {
      GET: { default: {}, actions: { tokens: {}, export: {} } },
      DELETE: { default: {} },
    },
  },
});
