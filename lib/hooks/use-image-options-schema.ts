'use client'

/**
 * The browser's one read of an image provider's options for a model:
 * `GET /api/v1/image-profiles?action=options-schema`, keyed by
 * `queryKeys.imageProfiles.optionsSchema(provider, model)`.
 *
 * The answer is the plugin's own (`image.getOptionsSchema`): which options
 * the model takes, under which stored keys, with which choices and defaults,
 * and whether it takes LoRA adapters. The image profile editor draws its
 * options panel from it, and the quick Generate Image dialog decides which
 * per-picture choices to offer from it, so no browser code asks a provider's
 * name what it supports.
 *
 * The request and the field lookup are `lib/ui/image-generation/options-schema.ts`,
 * where the Angular UI can read them too.
 *
 * @module hooks/use-image-options-schema
 */

import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { fetchImageOptionsSchema } from '@/lib/ui/image-generation/options-schema'

export { findOptionField } from '@/lib/ui/image-generation/options-schema'
export type { ImageOptionsSchemaAnswer } from '@/lib/ui/image-generation/options-schema'

/**
 * The options schema and LoRA support for a provider (a legacy name is
 * resolved by the server) and model. Disabled without a provider. While the
 * next answer is in flight the previous one stays up only if it came from the
 * same provider: a model switch keeps its panel, a provider switch does not
 * show the old provider's options against the new one.
 */
export function useImageOptionsSchema(provider: string | null | undefined, modelName: string | null | undefined) {
  const providerName = provider ?? ''
  const model = modelName ?? ''
  return useQuery({
    queryKey: queryKeys.imageProfiles.optionsSchema(providerName, model),
    queryFn: ({ signal }) => fetchImageOptionsSchema(providerName, model, signal),
    enabled: providerName !== '',
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === providerName ? previousData : undefined,
    retry: false,
  })
}
