/**
 * Atlas — collection endpoint for a project's tier.
 *
 * GET  /api/v1/projects/[id]/atlas                  — the tier's entries (`?includeArchived`)
 * GET  /api/v1/projects/[id]/atlas?action=folders   — its folders
 * GET  /api/v1/projects/[id]/atlas?action=overlaps  — terms its entries share with other entries or characters
 * POST /api/v1/projects/[id]/atlas                  — create an entry there
 * GET  …?action=export-lorebook — the tier (or `?folder=`) as a SillyTavern World Info file
 * POST …?action=duplicate | create-folder | rename-folder | delete-folder | move-items | copy-items
 * POST …?action=import-lorebook — file a World Info file or character book as entries
 *
 * Handler bodies: `lib/atlas/routes/atlas-route-factory.ts`.
 */

import { createAtlasCollectionHandlers } from '@/lib/atlas/routes/atlas-route-factory';
import { API } from '@/lib/api/contract';

export const { GET, POST } = createAtlasCollectionHandlers<{ id: string }>({
  contract: API['/api/v1/projects/[id]/atlas'],
  scope: 'project',
  paramsToId: ({ id }) => id,
  logTag: '[Projects Atlas v1]',
  logIdKey: 'projectId',
});
