/**
 * The `/api/v1/characters` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { atlasCollectionRoute, atlasItemRoute } from '../families/atlas';
import { disguiseCollectionRoute, disguiseItemRoute } from '../families/disguises';
import { inventoryCollectionRoute, inventoryItemRoute } from '../families/inventory';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '../families/wardrobe';

export const characters = defineResource({
  name: 'characters',
  routes: {
    '/api/v1/characters': {
      GET: { default: {} },
      POST: { default: {}, actions: { 'ai-wizard': {}, 'ai-wizard-stream': {}, import: {}, 'quick-create': {}, 'reset-builtins': {} } },
    },
    '/api/v1/characters/[id]': {
      GET: { default: {}, actions: { export: {}, chats: {}, 'cascade-preview': {}, 'default-partner': {}, 'get-tags': {}, stats: {}, 'depiction-guidelines': {}, 'vault-health': {} } },
      POST: { actions: { favorite: {}, avatar: {}, 'add-tag': {}, 'remove-tag': {}, 'toggle-controlled-by': {}, 'toggle-carina': {}, 'set-default-partner': {}, 'optimize-stream': {}, 'generate-external-prompt': {}, 'refresh-archive': {}, archive: {}, rehydrate: {}, rename: {}, 'repair-vault': {} } },
      PUT: { default: {}, actions: { 'depiction-guidelines': {}, 'patch-metadata': {} } },
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/atlas': atlasCollectionRoute(),
    '/api/v1/characters/[id]/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/characters/[id]/avatar-rolls': {
      GET: { default: {} },
    },
    '/api/v1/characters/[id]/avatar-rolls/[fileId]': {
      POST: { actions: { 'save-to-album': {}, 'set-avatar': {} } },
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/disguises': disguiseCollectionRoute({ get: ['reach'] }),
    '/api/v1/characters/[id]/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/characters/[id]/inventory': inventoryCollectionRoute(),
    '/api/v1/characters/[id]/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/characters/[id]/photos': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/characters/[id]/photos/[linkId]': {
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/plugin-data': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/characters/[id]/plugin-data/[pluginName]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/prompts': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/characters/[id]/prompts/[promptId]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/scenarios': {
      GET: { default: {} },
      POST: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/subprompts': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/characters/[id]/subprompts/[subpromptId]': {
      GET: { default: {} },
      PUT: { default: {} },
      DELETE: { default: {} },
    },
    '/api/v1/characters/[id]/wardrobe': wardrobeCollectionRoute(),
    '/api/v1/characters/[id]/wardrobe-images': {
      GET: { default: {} },
    },
    '/api/v1/characters/[id]/wardrobe/[itemId]': wardrobeItemRoute(),
  },
});
