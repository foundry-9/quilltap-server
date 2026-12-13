/**
 * Atlas — collection endpoint for a character's tier.
 *
 * GET  /api/v1/characters/[id]/atlas                  — the tier's entries (`?includeArchived`)
 * GET  /api/v1/characters/[id]/atlas?action=folders   — its folders
 * GET  /api/v1/characters/[id]/atlas?action=overlaps  — terms its entries share with other entries or characters
 * POST /api/v1/characters/[id]/atlas                  — create an entry there
 * GET  …?action=export-lorebook — the tier (or `?folder=`) as a SillyTavern World Info file
 * GET  …?action=card-lorebook — whether the character's imported card carried a lorebook
 * POST …?action=duplicate | create-folder | rename-folder | delete-folder | move-items | copy-items
 * POST …?action=import-lorebook — file a World Info file or character book as entries
 * POST …?action=import-card-lorebook — file the imported card's own lorebook as entries
 *
 * Handler bodies: `lib/atlas/routes/atlas-route-factory.ts`.
 */

import { createAtlasCollectionHandlers } from '@/lib/atlas/routes/atlas-route-factory';
import { handleCardLorebookSummary, handleImportCardLorebook } from '@/lib/atlas/routes/card-lorebook';
import { API } from '@/lib/api/contract';

export const { GET, POST } = createAtlasCollectionHandlers<{ id: string }>({
  contract: API['/api/v1/characters/[id]/atlas'],
  scope: 'character',
  paramsToId: ({ id }) => id,
  logTag: '[Characters Atlas v1]',
  logIdKey: 'characterId',
  extraGetActions: { 'card-lorebook': handleCardLorebookSummary },
  extraPostActions: { 'import-card-lorebook': handleImportCardLorebook },
});
