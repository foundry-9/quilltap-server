/**
 * Request schemas for the `/api/v1/connection-profiles` routes. The routes
 * parse with these objects and the registry
 * (`../resources/connection-profiles.ts`) declares them, so the two never
 * disagree. Data layer: imports only `zod` and `lib/schemas/**`.
 */
import { z } from 'zod';
import { ProviderEnum } from '@/lib/schemas/types';

// ============================================================================
// /api/v1/connection-profiles
// ============================================================================

export const testConnectionSchema = z.object({
  provider: ProviderEnum,
  apiKeyId: z.string().optional(),
  /**
   * A key that has not been stored yet. The setup wizard tests a key before
   * saving it, so a mistyped key never becomes a row. Takes precedence over
   * `apiKeyId`.
   */
  apiKey: z.string().trim().min(1).optional(),
  baseUrl: z.string().optional(),
});

export const testMessageSchema = z.object({
  provider: ProviderEnum,
  apiKeyId: z.string().optional(),
  baseUrl: z.string().optional(),
  modelName: z.string(),
  parameters: z
    .object({
      temperature: z.number().min(0).max(2).optional(),
      max_tokens: z.number().min(1).optional(),
      top_p: z.number().min(0).max(1).optional(),
    })
    .optional(),
});

/**
 * Body of `?action=auto-configure`: the profile being edited, unsaved. The
 * base URL and key are the route it reaches the model by, which decides what
 * the provider's own catalog says about it.
 */
export const autoConfigureSchema = z.strictObject({
  provider: z.string().trim().min(1),
  modelName: z.string().trim().min(1),
  baseUrl: z.string().nullish(),
  apiKeyId: z.string().nullish(),
});

/** Describes what `GET /api/v1/connection-profiles` reads; the handler does not parse with it. */
export const listConnectionProfilesQuery = z.object({
  imageCapable: z.string().optional(),
});

// ============================================================================
// /api/v1/connection-profiles/[id]
// ============================================================================

export const addTagSchema = z.object({
  tagId: z.uuid(),
});

export const removeTagSchema = z.object({
  tagId: z.uuid(),
});
