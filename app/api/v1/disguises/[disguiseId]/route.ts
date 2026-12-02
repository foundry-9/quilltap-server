/**
 * Quilltap General Disguises — item endpoint.
 *
 * GET    /api/v1/disguises/[disguiseId] — one disguise
 * PUT    /api/v1/disguises/[disguiseId] — edit it (`archived` archives, `imageFileId` picks the portrait)
 * DELETE /api/v1/disguises/[disguiseId] — delete it and its portraits
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseItemHandlers } from '@/lib/disguises/routes/disguise-route-factory';

export const { GET, PUT, DELETE, POST } = createDisguiseItemHandlers<{ disguiseId: string }>({
  scope: 'general',
  paramsToId: () => null,
  logTag: '[Disguises General v1]',
  logIdKey: 'generalId',
});
