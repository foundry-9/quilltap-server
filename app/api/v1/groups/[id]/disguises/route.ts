/**
 * Disguises — collection endpoint for a group's store.
 *
 * GET  /api/v1/groups/[id]/disguises                  — the shelf's disguises (`?includeArchived`)
 * GET  /api/v1/groups/[id]/disguises?action=folders   — its folders
 * POST /api/v1/groups/[id]/disguises                  — create a disguise there
 * POST …?action=duplicate | copy-from-character | create-folder | rename-folder | delete-folder | move-items | copy-items
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseCollectionHandlers } from '@/lib/disguises/routes/disguise-route-factory';

export const { GET, POST } = createDisguiseCollectionHandlers<{ id: string }>({
  scope: 'group',
  paramsToId: ({ id }) => id,
  logTag: '[Groups Disguises v1]',
  logIdKey: 'groupId',
});
