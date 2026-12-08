/**
 * The `/api/v1/theme-drafts` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const themeDrafts = defineResource({
  name: 'theme-drafts',
  routes: {
    '/api/v1/theme-drafts': {
      GET: { default: {} },
      POST: { default: {}, actions: { import: {} } },
    },
    '/api/v1/theme-drafts/[id]': {
      GET: { default: {}, actions: { export: {} } },
      POST: { actions: { install: {}, 'read-font': {}, 'add-font': {}, 'update-font': {}, 'remove-font': {}, 'add-licence-file': {}, 'add-image': {}, 'remove-file': {}, 'set-icon': {}, 'clear-icon': {}, 'set-subsystem': {}, 'set-manifest': {}, 'set-styles-file': {}, 'clear-styles-file': {} } },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
