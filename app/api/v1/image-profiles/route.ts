/**
 * Image Profiles API v1 - Collection Endpoint
 *
 * GET /api/v1/image-profiles - List image profiles (`?sortByCharacter=` puts a character's tag matches first)
 * POST /api/v1/image-profiles - Create an image profile
 * GET /api/v1/image-profiles?action=list-models - List a provider's image models
 * GET /api/v1/image-profiles?action=list-providers - List the image providers
 * GET /api/v1/image-profiles?action=options-schema - Per-provider (and per-model) image options schema
 * POST /api/v1/image-profiles?action=validate-key - Check a stored key
 * POST /api/v1/image-profiles?action=lora-metadata - Ask HuggingFace what it knows about a LoRA source
 *
 * Built by the profile route factory from the image kind's descriptor
 * (lib/profiles/routes/).
 */

import { createProfileCollectionRoutes } from '@/lib/profiles/routes/profile-route-factory';
import { imageProfileKind } from '@/lib/profiles/routes/descriptors';

export const { GET, POST } = createProfileCollectionRoutes(imageProfileKind);
