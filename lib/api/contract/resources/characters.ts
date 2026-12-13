/**
 * The `/api/v1/characters` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { deleteStoredFileQuery } from '../schemas/files';
import { atlasCollectionRoute, atlasItemRoute } from '../families/atlas';
import { disguiseCollectionRoute, disguiseItemRoute } from '../families/disguises';
import { inventoryCollectionRoute, inventoryItemRoute } from '../families/inventory';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '../families/wardrobe';
import {
  addTagSchema,
  avatarRollsListQuerySchema,
  avatarSchema,
  characterChatsQuery,
  characterScenarioItemQuery,
  createPromptSchema,
  createScenarioSchema,
  deleteCharacterQuery,
  exportCharacterQuery,
  generateExternalPromptSchema,
  listCharacterScenariosQuery,
  listCharactersQuery,
  patchMetadataSchema,
  photosListQuerySchema,
  quickCreateSchema,
  removeTagSchema,
  renameSchema,
  setDefaultPartnerSchema,
  updatePromptSchema,
  updateScenarioSchema,
  upsertPluginDataSchema,
  wizardRequestSchema,
} from '../schemas/characters';

export const characters = defineResource({
  name: 'characters',
  houseName: 'Aurora',
  summary: 'Characters: their fields, vaults, prompts, scenarios, photos, plugin data, wardrobe, inventory, disguises and Atlas',
  routes: {
    '/api/v1/characters': {
      GET: {
        default: read('List characters, newest first, filtered by archive state, NPC flag and controller', {
          query: listCharactersQuery,
          response: 'CharacterListResponse',
        }),
      },
      POST: {
        default: write('Create a character from the full set of writable fields', { response: 'CharacterCreatedResponse' }),
        actions: {
          'ai-wizard': read('Generate character fields with the AI wizard; calls the LLM provider and saves nothing', { input: wizardRequestSchema }),
          'ai-wizard-stream': read('Generate character fields with the AI wizard as an event stream; calls the LLM provider and saves nothing', {
            input: wizardRequestSchema,
            returns: 'sse',
          }),
          import: write('Import a SillyTavern character from a PNG card, a CharX archive, a JSON file or a JSON body'),
          'quick-create': write('Create a character with only a name and an optional connection profile', { input: quickCreateSchema, agentOnly: true }),
          'reset-builtins': destructive('Delete the built-in characters and import them again under their old ids'),
        },
      },
    },
    '/api/v1/characters/[id]': {
      GET: {
        default: read('Get one character with its default image and chat count', { response: 'CharacterResponse' }),
        actions: {
          export: read('Download the character as a SillyTavern JSON file or PNG card', { query: exportCharacterQuery, returns: 'bytes' }),
          chats: read("List a page of the character's chats, most recently active first, optionally searched", { query: characterChatsQuery }),
          'cascade-preview': read('Count the chats, images and memories that deleting the character would take with it'),
          'default-partner': read("Get the character's default partner id", { agentOnly: true }),
          'get-tags': read("List the character's tags"),
          stats: read("Count the character's memories, chats, wardrobe, inventory, photos, vault files and groups"),
          'depiction-guidelines': read("Read the depiction-guidelines file from the character's vault"),
          'vault-health': read("Report which vault keystone files are present and parse, from the character's row"),
        },
      },
      POST: {
        actions: {
          favorite: write('Toggle the favourite mark'),
          avatar: write("Set or clear the character's avatar image", { input: avatarSchema, response: 'CharacterAvatarResponse' }),
          'add-tag': write('Add a tag to the character', { input: addTagSchema }),
          'remove-tag': write('Remove a tag from the character', { input: removeTagSchema }),
          'toggle-controlled-by': write('Switch the character between user and LLM control'),
          'toggle-carina': write('Toggle whether the character can answer Carina queries'),
          'set-default-partner': write('Set or clear the default user-controlled partner', { input: setDefaultPartnerSchema }),
          'optimize-stream': write('Stream suggested refinements from memories and instructions, optionally saved to a vault file; calls the LLM and embedding providers', {
            returns: 'sse',
          }),
          'generate-external-prompt': read('Generate a standalone system prompt for use outside Quilltap; calls the LLM provider', {
            input: generateExternalPromptSchema,
          }),
          'refresh-archive': write("Queue a re-render and re-embed of every chat the character is in"),
          archive: destructive('Pack the character into an encrypted bundle and prune its vault', { response: 'CharacterArchivedResponse' }),
          rehydrate: destructive('Restore an archived character from its bundle', { response: 'CharacterRehydratedResponse' }),
          rename: destructive('Find and replace text across the character, its memories and its chats; a dry run by default', {
            input: renameSchema,
          }),
          'repair-vault': write('Seed missing vault keystone files; never touches a present one'),
        },
      },
      PUT: {
        default: write("Update the character's fields", { response: 'CharacterUpdatedResponse' }),
        actions: {
          'depiction-guidelines': write("Write the depiction-guidelines file in the character's vault; empty content clears it"),
          'patch-metadata': write("Set and remove keys in the character's fact sheet", { input: patchMetadataSchema }),
        },
      },
      DELETE: {
        default: destructive('Delete the character, optionally with the chats and images only it uses', { query: deleteCharacterQuery }),
      },
    },
    '/api/v1/characters/[id]/atlas': atlasCollectionRoute({ get: ['card-lorebook'], post: ['import-card-lorebook'] }),
    '/api/v1/characters/[id]/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/characters/[id]/avatar-rolls': {
      GET: { default: read('List the generated avatar images cached for the character, newest first', { query: avatarRollsListQuerySchema }) },
    },
    '/api/v1/characters/[id]/avatar-rolls/[fileId]': {
      POST: {
        actions: {
          'save-to-album': write("Copy an avatar roll into the character's photo album"),
          'set-avatar': write("Copy an avatar roll into the album if needed and make it the character's avatar"),
        },
      },
      DELETE: { default: destructive('Delete an avatar roll through `deleteStoredFile` and unbind the chats showing it; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`; an album copy stays', { query: deleteStoredFileQuery }) },
    },
    '/api/v1/characters/[id]/disguises': disguiseCollectionRoute({ get: ['reach'] }),
    '/api/v1/characters/[id]/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/characters/[id]/inventory': inventoryCollectionRoute({ character: true }),
    '/api/v1/characters/[id]/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/characters/[id]/photos': {
      GET: { default: read("List the photos in the character's vault album", { query: photosListQuerySchema }) },
      POST: {
        default: write("Add a photo to the character's album from an upload, a file id or a link id", { response: 'CharacterPhotoSavedResponse' }),
      },
    },
    '/api/v1/characters/[id]/photos/[linkId]': {
      DELETE: {
        default: destructive("Remove a photo from the character's album through `deleteStoredFile`; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`, which clears the avatar pointers to it first", { query: deleteStoredFileQuery, response: 'CharacterPhotoRemovedResponse' }),
      },
    },
    '/api/v1/characters/[id]/plugin-data': {
      GET: { default: read("Get every plugin's data for the character") },
      POST: { default: write("Create or replace one plugin's data for the character", { input: upsertPluginDataSchema }) },
    },
    '/api/v1/characters/[id]/plugin-data/[pluginName]': {
      GET: { default: read("Get one plugin's data for the character") },
      PUT: { default: write("Replace one plugin's data for the character with the request body") },
      DELETE: { default: destructive("Delete one plugin's data for the character") },
    },
    '/api/v1/characters/[id]/prompts': {
      GET: { default: read("List the character's system prompts") },
      POST: { default: write('Add a system prompt to the character', { input: createPromptSchema, response: 'CharacterPromptResponse' }) },
    },
    '/api/v1/characters/[id]/prompts/[promptId]': {
      GET: { default: read('Get one system prompt') },
      PUT: { default: write("Update a system prompt's name, content or default flag", { input: updatePromptSchema, response: 'CharacterPromptResponse' }) },
      DELETE: { default: destructive('Delete a system prompt') },
    },
    '/api/v1/characters/[id]/scenarios': {
      GET: { default: read("List the character's scenarios; archived ones only when asked", { query: listCharacterScenariosQuery }) },
      POST: { default: write('Add a scenario to the character', { input: createScenarioSchema, response: 'CharacterScenarioResponse' }) },
      PUT: { default: write('Update one scenario, named by the scenarioId parameter', { input: updateScenarioSchema, query: characterScenarioItemQuery }) },
      DELETE: { default: destructive('Remove one scenario, named by the scenarioId parameter', { query: characterScenarioItemQuery }) },
    },
    '/api/v1/characters/[id]/subprompts': {
      GET: { default: read("List the character's subprompts") },
      POST: { default: write('Create a subprompt in the character\'s vault') },
    },
    '/api/v1/characters/[id]/subprompts/[subpromptId]': {
      GET: { default: read('Get one subprompt') },
      PUT: { default: write("Update a subprompt's title or content; chats using it recompile their prompts") },
      DELETE: { default: destructive('Delete a subprompt and remove it from every chat seat that had it') },
    },
    '/api/v1/characters/[id]/wardrobe': wardrobeCollectionRoute({ character: true }),
    '/api/v1/characters/[id]/wardrobe-images': {
      GET: { default: read('List the generated pictures of every wardrobe item the character can reach, newest first') },
    },
    '/api/v1/characters/[id]/wardrobe/[itemId]': wardrobeItemRoute(),
  },
});
