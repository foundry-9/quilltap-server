/**
 * Character Wardrobe — collection endpoint.
 *
 * GET  /api/v1/characters/[id]/wardrobe                     — the character's own vault items
 * GET  /api/v1/characters/[id]/wardrobe?shared=true         — their whole wearable pool, merged on the
 *                                                             server (own > group > project > General);
 *                                                             `projectId` or `chatId` names the project tier
 * POST /api/v1/characters/[id]/wardrobe                     — create an item in the vault
 * GET  /api/v1/characters/[id]/wardrobe?action=instructions — read `Wardrobe/instructions.md`
 * POST /api/v1/characters/[id]/wardrobe?action=instructions — write (or clear) it
 *
 * Handler bodies: `lib/wardrobe/routes/wardrobe-route-factory.ts`.
 */

import { createWardrobeCollectionHandlers } from '@/lib/wardrobe/routes/wardrobe-route-factory';
import { API } from '@/lib/api/contract';

export const { GET, POST } = createWardrobeCollectionHandlers<{ id: string }>({
  contract: API['/api/v1/characters/[id]/wardrobe'],
  scope: 'character',
  paramsToId: ({ id }) => id,
  logTag: '[Wardrobe v1]',
  logIdKey: 'characterId',
});
