/**
 * The `/api/v1/image-profiles` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { imageOptionsSchemaQuery, listImageModelsQuery, listImageProfilesQuery } from '../schemas/image-profiles';

export const imageProfiles = defineResource({
  name: 'image-profiles',
  houseName: 'The Lantern',
  summary: 'Image profiles: the image provider, model, key and defaults that pictures are generated with',
  routes: {
    '/api/v1/image-profiles': {
      GET: {
        default: read('List image profiles with their keys and tags; `sortByCharacter` puts those matching a character\'s tags first', { query: listImageProfilesQuery }),
        actions: {
          'list-providers': read('List the image providers with their declared models and legacy names (the provider catalogue, filtered)', { agentOnly: true }),
          'list-models': write('List a provider\'s image models, live with a key (or none, for a provider that needs none) or its built-in list, and cache a live list (the provider door\'s image list); calls the image provider', { query: listImageModelsQuery, agentOnly: true }),
          'options-schema': read('Get the option fields and LoRA support the profile editor shows for a provider and model', { query: imageOptionsSchemaQuery }),
        },
      },
      POST: {
        default: write('Create an image profile; 409 when the name is taken'),
        actions: {
          'validate-key': read('Check a stored key by listing the provider\'s models (the provider door\'s image probe); calls the image provider', { agentOnly: true }),
          'lora-metadata': read('Ask HuggingFace what it knows about a LoRA source; renders no verdict'),
        },
      },
    },
    '/api/v1/image-profiles/[id]': {
      GET: { default: read('Get one image profile with its key information') },
      POST: {
        actions: {
          generate: write('Generate images with this profile and store them; calls the image provider, and the LLM provider to expand placeholders'),
        },
      },
      PUT: { default: write('Update an image profile; 409 when the new name is taken') },
      DELETE: { default: destructive('Delete an image profile') },
    },
  },
});
