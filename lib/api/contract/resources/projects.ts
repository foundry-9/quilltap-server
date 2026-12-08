/**
 * The `/api/v1/projects` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { atlasCollectionRoute, atlasItemRoute } from '../families/atlas';
import { disguiseCollectionRoute, disguiseItemRoute } from '../families/disguises';
import { inventoryCollectionRoute, inventoryItemRoute } from '../families/inventory';
import { ownerMountLinkRoutes } from '../families/mount-links';
import { scenarioItemRoute } from '../families/scenarios';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '../families/wardrobe';

export const projects = defineResource({
  name: 'projects',
  routes: {
    '/api/v1/projects': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/projects/[id]': {
      GET: { default: {}, actions: { 'list-characters': {}, 'list-chats': {}, 'list-files': {}, 'get-state': {}, 'get-background': {}, aesthetic: {} } },
      POST: { actions: { 'add-character': {}, 'add-chat': {}, 'add-file': {}, 'update-tool-settings': {} } },
      PUT: { default: {}, actions: { 'set-state': {}, aesthetic: {} } },
      DELETE: { default: {}, actions: { 'remove-character': {}, 'remove-chat': {}, 'remove-file': {}, 'reset-state': {} } },
    },
    '/api/v1/projects/[id]/atlas': atlasCollectionRoute(),
    '/api/v1/projects/[id]/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/projects/[id]/disguises': disguiseCollectionRoute(),
    '/api/v1/projects/[id]/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/projects/[id]/inventory': inventoryCollectionRoute(),
    '/api/v1/projects/[id]/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/projects/[id]/mount-points': ownerMountLinkRoutes(),
    '/api/v1/projects/[id]/scenarios': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/projects/[id]/scenarios/[scenarioPath]': scenarioItemRoute(),
    '/api/v1/projects/[id]/wardrobe': wardrobeCollectionRoute(),
    '/api/v1/projects/[id]/wardrobe/[itemId]': wardrobeItemRoute(),
  },
});
