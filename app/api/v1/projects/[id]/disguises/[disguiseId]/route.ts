/**
 * Disguises — item endpoint for a project's store.
 *
 * GET    /api/v1/projects/[id]/disguises/[disguiseId] — one disguise
 * PUT    /api/v1/projects/[id]/disguises/[disguiseId] — edit it (`archived` archives, `imageFileId` picks the portrait)
 * DELETE /api/v1/projects/[id]/disguises/[disguiseId] — delete it and its portraits
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseItemHandlers } from '@/lib/disguises/routes/disguise-route-factory';

export const { GET, PUT, DELETE, POST } = createDisguiseItemHandlers<{ id: string; disguiseId: string }>({
  scope: 'project',
  paramsToId: ({ id }) => id,
  logTag: '[Projects Disguises v1]',
  logIdKey: 'projectId',
});
