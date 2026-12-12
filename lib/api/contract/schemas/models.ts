/**
 * Request schemas for the `/api/v1/models` route. The route parses with these
 * objects and the registry (`../resources/models.ts`) declares them, so the
 * two never disagree; the `…Query` object says what the handler reads and
 * parses nothing. Data layer: imports only `zod` and `lib/schemas/**`.
 */
import { z } from 'zod';
import { ProviderCapabilitySchema } from '@/lib/schemas/provider-kind';

// A provider addressed directly: every POST on this route names one.
export const providerTargetSchema = z
  .object({
    provider: z.string().min(1, 'Provider is required'),
    apiKeyId: z.string().nullable().optional(),
    baseUrl: z.string().nullable().optional(),
  })
  .strict();

export const modelActionSchema = providerTargetSchema
  .extend({ model: z.string().trim().min(1, 'Model is required').max(500) })
  .strict();

/**
 * `POST /api/v1/models`: list a provider's models for one kind of profile
 * (`capability`, default `chat`). `source` (image and embedding): `builtin`
 * gives the plugin's own list without asking the provider, `provider` asks
 * the provider only, `auto` (the default) asks when it can and falls back.
 */
export const listProviderModelsSchema = providerTargetSchema
  .extend({
    capability: ProviderCapabilitySchema.optional(),
    source: z.enum(['auto', 'provider', 'builtin']).optional(),
  })
  .strict();

/**
 * `POST /api/v1/models?action=probe`: ask a provider whether it answers, for
 * one kind of profile (`capability`, default `chat`). `apiKey` is a key that
 * has not been stored (the setup wizard tests before it saves); it is used
 * instead of `apiKeyId` and never stored. Chat with `modelName` sends one
 * short test message; embedding embeds one short text with `modelName`.
 */
export const probeProviderSchema = z
  .object({
    capability: ProviderCapabilitySchema.optional(),
    provider: z.string().min(1, 'Provider is required'),
    apiKeyId: z.string().nullable().optional(),
    apiKey: z.string().trim().min(1).optional(),
    baseUrl: z.string().nullable().optional(),
    modelName: z.string().nullable().optional(),
    parameters: z
      .object({
        temperature: z.number().min(0).max(2).optional(),
        max_tokens: z.number().min(1).optional(),
        top_p: z.number().min(0).max(1).optional(),
      })
      .optional(),
    dimensions: z.number().int().positive().nullable().optional(),
  })
  .strict();

/** Describes what `GET /api/v1/models` reads; the handler does not parse with it. */
export const listModelsQuery = z.object({
  provider: z.string().optional(),
});
