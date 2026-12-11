/**
 * Embedding Profiles API v1 - Individual Profile Endpoint
 *
 * GET /api/v1/embedding-profiles/[id] - Get a profile
 * PUT /api/v1/embedding-profiles/[id] - Update a profile (re-embeds when the default's output changes)
 * DELETE /api/v1/embedding-profiles/[id] - Delete a profile
 * POST /api/v1/embedding-profiles/[id]?action=refit - Queue a vocabulary refit (Built-in only)
 * POST /api/v1/embedding-profiles/[id]?action=reindex - Queue re-embedding; body `{ scope: 'all' | 'mismatched-dim' }` (default 'all')
 * POST /api/v1/embedding-profiles/[id]?action=reapply - Slice and renormalise stored vectors to the profile's truncated size (no provider call)
 *
 * Built by the profile route factory from the embedding kind's descriptor
 * (lib/profiles/routes/).
 */

import { createProfileItemRoutes } from '@/lib/profiles/routes/profile-route-factory';
import { embeddingProfileKind } from '@/lib/profiles/routes/descriptors';

export const { GET, PUT, DELETE, POST } = createProfileItemRoutes(embeddingProfileKind);
