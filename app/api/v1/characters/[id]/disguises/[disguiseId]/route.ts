/**
 * Disguises — item endpoint for a character's vault.
 *
 * GET    /api/v1/characters/[id]/disguises/[disguiseId] — one disguise
 * PUT    /api/v1/characters/[id]/disguises/[disguiseId] — edit it (`archived` archives, `imageFileId` picks the portrait)
 * DELETE /api/v1/characters/[id]/disguises/[disguiseId] — delete it and its portraits
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseItemHandlers } from '@/lib/disguises/routes/disguise-route-factory';

export const { GET, PUT, DELETE, POST } = createDisguiseItemHandlers<{ id: string; disguiseId: string }>({
  scope: 'character',
  paramsToId: ({ id }) => id,
  logTag: '[Characters Disguises v1]',
  logIdKey: 'characterId',
});
