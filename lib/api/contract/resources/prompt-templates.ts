/**
 * The `/api/v1/prompt-templates` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { createTemplateSchema, updateTemplateSchema } from '../schemas/prompt-templates';

export const promptTemplates = defineResource({
  name: 'prompt-templates',
  summary: 'System prompt templates: the built-in set and the user\'s own',
  routes: {
    '/api/v1/prompt-templates': {
      GET: { default: read('List prompt templates, built-in and user-made') },
      POST: { default: write('Create a user prompt template', { input: createTemplateSchema }) },
    },
    '/api/v1/prompt-templates/[id]': {
      GET: { default: read('Get one prompt template') },
      PUT: { default: write('Update a user prompt template; built-in templates answer 403', { input: updateTemplateSchema }) },
      DELETE: { default: destructive('Delete a user prompt template; built-in templates answer 403') },
    },
  },
});
