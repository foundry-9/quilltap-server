/**
 * Image Profiles API v1 - Individual Profile Endpoint
 *
 * GET /api/v1/image-profiles/[id] - Get a profile
 * PUT /api/v1/image-profiles/[id] - Update a profile
 * DELETE /api/v1/image-profiles/[id] - Delete a profile
 * POST /api/v1/image-profiles/[id]?action=generate - Generate images with this profile
 *
 * Built by the profile route factory from the image kind's descriptor
 * (lib/profiles/routes/).
 */

import { createProfileItemRoutes } from '@/lib/profiles/routes/profile-route-factory';
import { imageProfileKind } from '@/lib/profiles/routes/descriptors';

export const { GET, PUT, DELETE, POST } = createProfileItemRoutes(imageProfileKind);
