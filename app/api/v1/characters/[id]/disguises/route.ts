/**
 * Disguises — collection endpoint for a character's vault.
 *
 * GET  /api/v1/characters/[id]/disguises                  — the shelf's disguises (`?includeArchived`)
 * GET  /api/v1/characters/[id]/disguises?action=folders   — its folders
 * GET  /api/v1/characters/[id]/disguises?action=reach&projectId=&chatId= — the disguises this character can be given
 * POST /api/v1/characters/[id]/disguises                  — create a disguise there
 * POST …?action=duplicate | copy-from-character | create-folder | rename-folder | delete-folder | move-items | copy-items
 *
 * Handler bodies: `lib/disguises/routes/disguise-route-factory.ts`.
 */

import { createDisguiseCollectionHandlers } from '@/lib/disguises/routes/disguise-route-factory';

export const { GET, POST } = createDisguiseCollectionHandlers<{ id: string }>({
  scope: 'character',
  paramsToId: ({ id }) => id,
  logTag: '[Characters Disguises v1]',
  logIdKey: 'characterId',
  // The wearer's pool: own vault, groups, the project (or the chat's), General.
  reach: true,
});
