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
 * Client code: from `lib/plugins/` it imports types and the pure
 * `fieldAppliesToModel` only.
 *
 * @module hooks/use-image-options-schema
 */

import { useQuery } from '@tanstack/react-query'
import type { ImageLoraSupport, ProviderOptionField, ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { fieldAppliesToModel } from '@/lib/plugins/model-matchers'

/** What the options-schema action answers. */
export interface ImageOptionsSchemaAnswer {
  optionsSchema?: ProviderOptionsSchema | null
  loraSupport?: ImageLoraSupport | null
}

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
    queryFn: ({ signal }) => {
      const url = new URL('/api/v1/image-profiles', window.location.origin)
      url.searchParams.set('action', 'options-schema')
      url.searchParams.set('provider', providerName)
      if (model) {
        url.searchParams.set('model', model)
      }
      return apiFetch<ImageOptionsSchemaAnswer>(url.toString(), { signal })
    },
    enabled: providerName !== '',
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === providerName ? previousData : undefined,
    retry: false,
  })
}

/**
 * The schema's field stored under `key`, in any group, when it applies to
 * the model (`appliesToModels`), or undefined.
 */
export function findOptionField(
  schema: ProviderOptionsSchema | null | undefined,
  key: string,
  modelName?: string
): ProviderOptionField | undefined {
  for (const group of schema?.groups ?? []) {
    const field = group.fields.find(
      (candidate) => candidate.key === key && fieldAppliesToModel(candidate.appliesToModels, modelName)
    )
    if (field) return field
  }
  return undefined
}
