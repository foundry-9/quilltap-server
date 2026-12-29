/**
 * The `/api/v1/image-profiles` routes: every verb and the `?action=` names it answers.
 * The shared verbs come from the profile family (`../families/profiles.ts`);
 * the actions below are the image kind's own.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, read, write } from '../define';
import { profileRoutes } from '../families/profiles';
import { imageGenerateProgressQuery, imageOptionsSchemaQuery, listImageModelsQuery, listImageProfilesQuery } from '../schemas/image-profiles';

export const imageProfiles = defineResource({
  name: 'image-profiles',
  houseName: 'The Lantern',
  summary: 'Image profiles: the image provider, model, key and defaults that pictures are generated with',
  routes: {
    ...profileRoutes('image', {
      list: { note: '`sortByCharacter` puts those matching a character\'s tags first', query: listImageProfilesQuery },
      collection: {
        GET: {
          'list-providers': read('List the image providers with their declared models and legacy names (the provider catalogue, filtered)', { agentOnly: true }),
          'list-models': write('List a provider\'s image models, live with a key (or none, for a provider that needs none) or its built-in list, and cache a live list (the provider door\'s image list); calls the image provider', { query: listImageModelsQuery, agentOnly: true }),
          'options-schema': read('Get the option fields and LoRA support the profile editor and the Generate Image dialog show for a provider and model', { query: imageOptionsSchemaQuery }),
          'generate-progress': read('Stream the stages of a generation started with this `progressId` (SSE: `stage` events, then `done` or `error`)', { returns: 'sse', query: imageGenerateProgressQuery }),
        },
        POST: {
          'validate-key': read('Check a stored key by listing the provider\'s models (the provider door\'s image probe); calls the image provider', { agentOnly: true }),
          'lora-metadata': read('Ask HuggingFace what it knows about a LoRA source; renders no verdict'),
        },
      },
      item: {
        POST: {
          generate: write('Generate images with this profile and store them; calls the image provider, and the LLM provider to expand placeholders or (`useScene`) to craft the prompt from the chat\'s scene. `parameters` overrides the profile\'s options for this call only; `fileForChat: false` leaves the pictures unfiled until kept; `failed` counts the pictures that came back empty or could not be stored; a failure answers `failure` (stage, kind, the provider\'s message, duration)'),
        },
      },
    }),
  },
});
