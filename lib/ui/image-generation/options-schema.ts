/**
 * An image provider's options for a model: the request
 * (`GET /api/v1/image-profiles?action=options-schema`), its answer, and the
 * lookup of one option in it. For both UIs: from `lib/plugins/` it imports the
 * pure `fieldAppliesToModel` only.
 *
 * @module lib/ui/image-generation/options-schema
 */

import type { ImageLoraSupport, ProviderOptionField, ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import { apiFetch } from '@/lib/query/fetcher'
import { fieldAppliesToModel } from '@/lib/plugins/model-matchers'

/** What the options-schema action answers. */
export interface ImageOptionsSchemaAnswer {
  optionsSchema?: ProviderOptionsSchema | null
  loraSupport?: ImageLoraSupport | null
}

/** Ask for the options schema and LoRA support of a provider and, when named, a model. */
export function fetchImageOptionsSchema(
  provider: string,
  model: string,
  signal: AbortSignal,
): Promise<ImageOptionsSchemaAnswer> {
  const url = new URL('/api/v1/image-profiles', window.location.origin)
  url.searchParams.set('action', 'options-schema')
  url.searchParams.set('provider', provider)
  if (model) {
    url.searchParams.set('model', model)
  }
  return apiFetch<ImageOptionsSchemaAnswer>(url.toString(), { signal })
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
