/**
 * Embedding Profiles API v1 - Collection Endpoint
 *
 * GET /api/v1/embedding-profiles - List embedding profiles, with vocabulary and embedding stats
 * POST /api/v1/embedding-profiles - Create an embedding profile
 * POST /api/v1/embedding-profiles?action=test - Embed one short text with an unsaved profile's settings
 * GET /api/v1/embedding-profiles?action=list-models - List the declared embedding models
 * GET /api/v1/embedding-profiles?action=fetch-models&provider=OLLAMA&baseUrl=...&apiKeyId=... - Fetch installed models from a provider
 * GET /api/v1/embedding-profiles?action=list-providers - List the embedding providers
 *
 * Built by the profile route factory from the embedding kind's descriptor
 * (lib/profiles/routes/).
 */

import { createProfileCollectionRoutes } from '@/lib/profiles/routes/profile-route-factory';
import { embeddingProfileKind } from '@/lib/profiles/routes/descriptors';

export const { GET, POST } = createProfileCollectionRoutes(embeddingProfileKind);
