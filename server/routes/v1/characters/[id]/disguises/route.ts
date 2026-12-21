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
import { API } from '@/lib/api/contract';

// The contract adds `reach` to GET: the wearer's pool (own vault, groups, the project or the chat's, General).
export const { GET, POST } = createDisguiseCollectionHandlers({
  contract: API['/api/v1/characters/[id]/disguises'],
  scope: 'character',
  paramsToId: ({ id }: { id: string }) => id,
  logTag: '[Characters Disguises v1]',
  logIdKey: 'characterId',
});
