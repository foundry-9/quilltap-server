/**
 * The `/api/v1/plugins` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const plugins = defineResource({
  name: 'plugins',
  routes: {
    '/api/v1/plugins': {
      GET: { default: {}, actions: { 'check-upgrades': {} } },
      POST: { actions: { search: {}, install: {}, uninstall: {} } },
    },
    '/api/v1/plugins/[name]': {
      GET: { default: {}, actions: { 'get-config': {} } },
      POST: { actions: { 'set-config': {} } },
      PUT: { default: {} },
    },
  },
});
