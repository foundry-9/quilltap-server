/**
 * Connection Profiles API v1 - Individual Profile Endpoint
 *
 * GET /api/v1/connection-profiles/[id] - Get a profile
 * GET /api/v1/connection-profiles/[id]?action=get-tags - Get the profile's tags
 * PUT /api/v1/connection-profiles/[id] - Update a profile
 * DELETE /api/v1/connection-profiles/[id] - Delete a profile
 * POST /api/v1/connection-profiles/[id]?action=add-tag - Add a tag
 * POST /api/v1/connection-profiles/[id]?action=remove-tag - Remove a tag
 * POST /api/v1/connection-profiles/[id]?action=auto-configure - Auto-configure the profile's settings
 *
 * Built by the profile route factory from the connection kind's descriptor
 * (lib/profiles/routes/).
 */

import { createProfileItemRoutes } from '@/lib/profiles/routes/profile-route-factory';
import { connectionProfileKind } from '@/lib/profiles/routes/descriptors';

// Disable caching
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const { GET, PUT, DELETE, POST } = createProfileItemRoutes(connectionProfileKind);
