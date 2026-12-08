/**
 * The `/api/v1/groups` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource } from '../define';
import { atlasCollectionRoute, atlasItemRoute } from '../families/atlas';
import { disguiseCollectionRoute, disguiseItemRoute } from '../families/disguises';
import { inventoryCollectionRoute, inventoryItemRoute } from '../families/inventory';
import { ownerMountLinkRoutes } from '../families/mount-links';
import { scenarioItemRoute } from '../families/scenarios';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '../families/wardrobe';

export const groups = defineResource({
  name: 'groups',
  routes: {
    '/api/v1/groups': {
      GET: { default: {}, actions: { scenarios: {} } },
      POST: { default: {} },
    },
    '/api/v1/groups/[id]': {
      GET: { default: {}, actions: { members: {}, 'get-state': {} } },
      POST: { actions: { addMember: {} } },
      PUT: { default: {}, actions: { 'set-state': {} } },
      DELETE: { default: {}, actions: { removeMember: {}, 'reset-state': {} } },
    },
    '/api/v1/groups/[id]/atlas': atlasCollectionRoute(),
    '/api/v1/groups/[id]/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/groups/[id]/disguises': disguiseCollectionRoute(),
    '/api/v1/groups/[id]/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/groups/[id]/inventory': inventoryCollectionRoute(),
    '/api/v1/groups/[id]/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/groups/[id]/mount-points': ownerMountLinkRoutes(),
    '/api/v1/groups/[id]/scenarios': {
      GET: { default: {} },
      POST: { default: {} },
    },
    '/api/v1/groups/[id]/scenarios/[scenarioPath]': scenarioItemRoute(),
    '/api/v1/groups/[id]/wardrobe': wardrobeCollectionRoute(),
    '/api/v1/groups/[id]/wardrobe/[itemId]': wardrobeItemRoute(),
  },
});
