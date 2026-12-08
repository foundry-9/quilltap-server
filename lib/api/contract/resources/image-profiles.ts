/**
 * The `/api/v1/image-profiles` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const imageProfiles = defineResource({
  name: 'image-profiles',
  routes: {
    '/api/v1/image-profiles': {
      GET: { default: {}, actions: { 'list-providers': {}, 'list-models': {}, 'options-schema': {} } },
      POST: { default: {}, actions: { 'validate-key': {}, 'lora-metadata': {} } },
    },
    '/api/v1/image-profiles/[id]': {
      GET: { default: {} },
      POST: { actions: { generate: {} } },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
  },
});
