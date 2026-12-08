/**
 * The `/api/v1/model-classes` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';

export const modelClasses = defineResource({
  name: 'model-classes',
  routes: {
    '/api/v1/model-classes': {
      GET: { default: {} },
    },
  },
});
