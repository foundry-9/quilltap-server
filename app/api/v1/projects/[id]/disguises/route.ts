/**
 * Disguises — collection endpoint for a project's store.
 *
 * GET  /api/v1/projects/[id]/disguises                  — the shelf's disguises (`?includeArchived`)
 * GET  /api/v1/projects/[id]/disguises?action=folders   — its folders
 * POST /api/v1/projects/[id]/disguises                  — create a disguise there
 * POST …?action=duplicate | copy-from-character | create-folder | rename-folder | delete-folder | move-items | copy-items
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseCollectionHandlers } from '@/lib/disguises/routes/disguise-route-factory';
import { API } from '@/lib/api/contract';

export const { GET, POST } = createDisguiseCollectionHandlers<{ id: string }>({
  contract: API['/api/v1/projects/[id]/disguises'],
  scope: 'project',
  paramsToId: ({ id }) => id,
  logTag: '[Projects Disguises v1]',
  logIdKey: 'projectId',
});
