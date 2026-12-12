/**
 * The `/api/v1/model-classes` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read } from '../define';

export const modelClasses = defineResource({
  name: 'model-classes',
  summary: 'LLM model classes: the capability tiers a connection profile may name',
  routes: {
    '/api/v1/model-classes': {
      GET: { default: read('List the model class definitions') },
    },
  },
});
