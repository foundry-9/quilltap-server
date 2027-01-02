/**
 * The `/api/v1/projects` routes: every verb and the `?action=` names it answers.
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
  addCharacterSchema,
  addChatSchema,
  addFileSchema,
  aestheticKindQuery,
  createProjectSchema,
  listProjectChatsQuery,
  listProjectScenariosQuery,
  removeCharacterSchema,
  removeChatSchema,
  removeFileSchema,
  updateProjectSchema,
  updateToolSettingsSchema,
} from '../schemas/projects';
import { historyFilingActionSchema, updateHistorySchema } from '../schemas/history';

export const projects = defineResource({
  name: 'projects',
  houseName: 'Prospero',
  summary: 'Projects: a character roster, chats and files, instructions, state, and a document store of their own',
  routes: {
    '/api/v1/projects': {
      GET: { default: read('List projects, newest first, with chat, file and character counts') },
      POST: { default: write('Create a project with its document store and Scenarios folder', { input: createProjectSchema }) },
    },
    '/api/v1/projects/[id]': {
      GET: {
        default: read('Get one project with its roster expanded and chat, file and character counts'),
        actions: {
          'list-characters': read("List the project's roster characters", { agentOnly: true }),
          'list-chats': read("List the project's chats, most recent activity first, paged, with participants and tags", { query: listProjectChatsQuery }),
          'list-files': read("List the project's files from its document store, else from the files table"),
          'get-state': read("Get the project's state"),
          'get-background': read("Get the project's story background URL according to its display mode"),
          aesthetic: read("Read the project's Lantern or Aurora aesthetic file", { query: aestheticKindQuery }),
          history: read("Read the project's running history, with the filings that want attention"),
        },
      },
      POST: {
        actions: {
          'add-character': write('Add a character to the roster; archived characters are refused', { input: addCharacterSchema }),
          'add-chat': write('Move a chat into the project', { agentOnly: true, input: addChatSchema }),
          'add-file': write("Move a file from Quilltap Uploads or another project's store into the project's store", { agentOnly: true, input: addFileSchema }),
          'update-tool-settings': write("Set the project's default disabled tools and tool groups", { input: updateToolSettingsSchema }),
          'history-sweep': write("Queue a sweep of the project's history now; the sweep calls a provider"),
          'history-filing': write("Mark a history entry reviewed, delete it, or accept or discard a standing-facts proposal (accepting may call a provider)", { input: historyFilingActionSchema }),
        },
      },
      PUT: {
        default: write("Update a project's fields and defaults", { input: updateProjectSchema }),
        actions: {
          'set-state': write("Replace the project's state"),
          aesthetic: write("Write the project's Lantern or Aurora aesthetic file; empty content deletes it", { query: aestheticKindQuery }),
          history: write("Start the project's running history, or change its sweep", { input: updateHistorySchema }),
        },
      },
      DELETE: {
        default: destructive('Delete a project, its store links and its running history, detaching its chats and files; its own store is left orphaned; answers the stores whose files name it still, each with the reason (frozen, converting or unwritable)', { response: 'DeletedFromFilesResponse' }),
        actions: {
          'remove-character': write('Remove a character from the roster', { input: removeCharacterSchema }),
          'remove-chat': write('Take a chat out of the project; 409 when it is not in this project, and it stays where it is', { input: removeChatSchema }),
          'remove-file': write("Move a file out of the project's store into Quilltap Uploads", { input: removeFileSchema }),
          'reset-state': destructive("Clear the project's state, returning the previous state"),
        },
      },
    },
    '/api/v1/projects/[id]/atlas': atlasCollectionRoute(),
    '/api/v1/projects/[id]/atlas/[entryId]': atlasItemRoute(),
    '/api/v1/projects/[id]/disguises': disguiseCollectionRoute(),
    '/api/v1/projects/[id]/disguises/[disguiseId]': disguiseItemRoute(),
    '/api/v1/projects/[id]/inventory': inventoryCollectionRoute(),
    '/api/v1/projects/[id]/inventory/[itemId]': inventoryItemRoute(),
    '/api/v1/projects/[id]/mount-points': ownerMountLinkRoutes(),
    '/api/v1/projects/[id]/scenarios': {
      GET: { default: read("List the project's scenarios with frontmatter parsed; archived ones only with includeArchived", { query: listProjectScenariosQuery }) },
      POST: { default: write("Create a scenario file in the project's Scenarios folder, provisioning its store first") },
    },
    '/api/v1/projects/[id]/scenarios/[scenarioPath]': scenarioItemRoute(),
    '/api/v1/projects/[id]/wardrobe': wardrobeCollectionRoute(),
    '/api/v1/projects/[id]/wardrobe/[itemId]': wardrobeItemRoute(),
  },
});
