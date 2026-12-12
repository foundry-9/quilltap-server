/**
 * The kinds of work a provider can be asked for: a chat model, image
 * generation, embeddings, or web search. Named once here; the provider
 * catalogue (`lib/plugins/provider-catalogue.ts`) and the
 * `GET /api/v1/providers?capability=` query read it.
 */
import { z } from 'zod';

export const ProviderKindSchema = z.enum(['chat', 'image', 'embedding', 'search']);

export type ProviderKind = z.infer<typeof ProviderKindSchema>;

/**
 * The kinds of profile a provider's models are listed and probed for (the
 * provider door, `POST /api/v1/models`): every kind but search.
 */
export const ProviderCapabilitySchema = ProviderKindSchema.exclude(['search']);

export type ProviderCapability = z.infer<typeof ProviderCapabilitySchema>;
