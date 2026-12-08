/**
 * Disguises — item endpoint for a group's store.
 *
 * GET    /api/v1/groups/[id]/disguises/[disguiseId] — one disguise
 * PUT    /api/v1/groups/[id]/disguises/[disguiseId] — edit it (`archived` archives, `imageFileId` picks the portrait)
 * DELETE /api/v1/groups/[id]/disguises/[disguiseId] — delete it and its portraits
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseItemHandlers } from '@/lib/disguises/routes/disguise-route-factory';
import { API } from '@/lib/api/contract';

export const { GET, PUT, DELETE, POST } = createDisguiseItemHandlers<{ id: string; disguiseId: string }>({
  contract: API['/api/v1/groups/[id]/disguises/[disguiseId]'],
  scope: 'group',
  paramsToId: ({ id }) => id,
  logTag: '[Groups Disguises v1]',
  logIdKey: 'groupId',
});
