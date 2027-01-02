/**
 * The `/api/v1/groups` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';
import { atlasCollectionRoute, atlasItemRoute } from '../families/atlas';
import { disguiseCollectionRoute, disguiseItemRoute } from '../families/disguises';
import { inventoryCollectionRoute, inventoryItemRoute } from '../families/inventory';
import { ownerMountLinkRoutes } from '../families/mount-links';
import { scenarioItemRoute } from '../families/scenarios';
import { wardrobeCollectionRoute, wardrobeItemRoute } from '../families/wardrobe';
import {
  addMemberSchema,
  createGroupSchema,
  groupScenariosQuery,
  listGroupScenariosQuery,
  listGroupsQuery,
  removeMemberSchema,
  updateGroupSchema,
} from '../schemas/groups';
import { historyFilingActionSchema, updateHistorySchema } from '../schemas/history';

export const groups = defineResource({
  name: 'groups',
  summary: 'Character groups: members, standing instructions, state, and a document store with Scenarios and Knowledge folders',
  routes: {
    '/api/v1/groups': {
      GET: {
        default: read('List groups, newest first, with member counts; optionally only those any of the given characters belongs to', { query: listGroupsQuery }),
        actions: {
          scenarios: read("List the scenarios of every group any of the given characters belongs to, by group name", { query: groupScenariosQuery }),
        },
      },
      POST: { default: write('Create a group with its document store and Scenarios and Knowledge folders', { input: createGroupSchema }) },
    },
    '/api/v1/groups/[id]': {
      GET: {
        default: read('Get one group with its member count'),
        actions: {
          members: read("List the group's member characters, archived ones flagged"),
          'get-state': read("Get the group's own state"),
          history: read("Read the group's running history, with the filings that want attention"),
        },
      },
      POST: {
        actions: {
          addMember: write('Add a character to the group; archived characters are refused', { input: addMemberSchema }),
          'history-sweep': write("Queue a sweep of the group's history now; the sweep calls a provider"),
          'history-filing': write("Mark a history entry reviewed, delete it, or accept or discard a standing-facts proposal (accepting may call a provider)", { input: historyFilingActionSchema }),
        },
      },
      PUT: {
        default: write("Update a group's name, description, instructions, color or icon", { input: updateGroupSchema }),
        actions: {
          'set-state': write("Replace the group's state"),
          history: write("Start the group's running history, or change its sweep and the projects it reads", { input: updateHistorySchema }),
        },
      },
      DELETE: {
        default: destructive('Delete a group, its memberships, its store links and its running history; its own store is left orphaned'),
        actions: {
          removeMember: write('Remove a character from the group', { input: removeMemberSchema }),
          'reset-state': destructive("Clear the group's state, returning the previous state"),
        },
      },
    },
    '/api/v1/groups/[id]/atlas': atlasCollectionRoute(),
    '/api/v1/groups/[id]/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/groups/[id]/disguises': disguiseCollectionRoute(),
    '/api/v1/groups/[id]/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/groups/[id]/inventory': inventoryCollectionRoute(),
    '/api/v1/groups/[id]/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/groups/[id]/mount-points': ownerMountLinkRoutes(),
    '/api/v1/groups/[id]/scenarios': {
      GET: { default: read("List the group's scenarios with frontmatter parsed; archived ones only with includeArchived", { query: listGroupScenariosQuery }) },
      POST: { default: write("Create a scenario file in the group's Scenarios folder, provisioning its store and Knowledge folder first") },
    },
    '/api/v1/groups/[id]/scenarios/[scenarioPath]': scenarioItemRoute(),
    '/api/v1/groups/[id]/wardrobe': wardrobeCollectionRoute(),
    '/api/v1/groups/[id]/wardrobe/[itemId]': wardrobeItemRoute(),
  },
});
