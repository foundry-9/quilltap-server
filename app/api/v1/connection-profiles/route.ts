/**
 * Connection Profiles API v1 - Collection Endpoint
 *
 * GET /api/v1/connection-profiles - List profiles in sort order (`?imageCapable=true` keeps image-capable ones)
 * POST /api/v1/connection-profiles - Create a profile
 * POST /api/v1/connection-profiles?action=test-connection - Test connection settings
 * POST /api/v1/connection-profiles?action=test-message - Send a test message
 * POST /api/v1/connection-profiles?action=reorder - Set several sort indices
 * POST /api/v1/connection-profiles?action=reset-sort - Reset the sort order
 * POST /api/v1/connection-profiles?action=auto-configure - Suggest settings for an unsaved profile
 *
 * Built by the profile route factory from the connection kind's descriptor
 * (lib/profiles/routes/).
 */

import { createProfileCollectionRoutes } from '@/lib/profiles/routes/profile-route-factory';
import { connectionProfileKind } from '@/lib/profiles/routes/descriptors';

// Disable caching
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const { GET, POST } = createProfileCollectionRoutes(connectionProfileKind);
