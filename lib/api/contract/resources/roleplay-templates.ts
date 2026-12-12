/**
 * The `/api/v1/roleplay-templates` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';

export const roleplayTemplates = defineResource({
  name: 'roleplay-templates',
  houseName: 'Aurora',
  summary: 'Roleplay templates: formatting instructions, delimiters and rendering patterns added to character system prompts',
  routes: {
    '/api/v1/roleplay-templates': {
      GET: { default: read('List roleplay templates, built-in first, then by name') },
      POST: { default: write('Create a roleplay template, deriving rendering patterns from its delimiters when none are sent; 409 on a taken name') },
    },
    '/api/v1/roleplay-templates/[id]': {
      GET: { default: read('Get one roleplay template, with rendering patterns derived when it has none') },
      PUT: { default: write('Update a user roleplay template; built-in templates answer 403, a taken name 409') },
      DELETE: { default: destructive('Delete a user roleplay template; built-in templates answer 403') },
    },
  },
});
