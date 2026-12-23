/**
 * The image profile's form: its draft, what it opens with, the plugin's
 * built-in models and the options map a change writes. Pure; shared by the
 * React editor (`components/profiles/ImageProfileEditor.tsx`) and the Angular
 * one (5.0 port).
 *
 * @module lib/ui/profiles/image-form
 */

import type { ImageLoraSpec } from '@quilltap/plugin-sdk'
import type { ApiKeyRow, ImageProfileRow } from '@/lib/query/entity-lists'
import {
  providerRow,
  providersForKind,
  withProviderChosen,
  type ProfileProviderRow,
} from '@/lib/ui/profiles/provider-facts'

/** A provider as `GET /api/v1/providers` lists it, as far as the image editor reads one. */
export interface ImageProviderRow extends ProfileProviderRow {
  imageModels?: Array<{ id: string }>
}

export interface ImageDraft {
  name: string
  provider: string
  apiKeyId: string
  baseUrl: string
  modelName: string
  parameters: Record<string, unknown>
  isDefault: boolean
  isDangerousCompatible: boolean
}

/** The plugin's built-in models for a provider (its catalogue row's `imageModels`). */
export function builtInModels(providers: ImageProviderRow[], provider: string): string[] {
  return (providerRow(providers, provider)?.imageModels ?? []).map((model) => model.id)
}

export function openingImageDraft(
  profile: ImageProfileRow | null,
  initialProvider: string | undefined,
  providers: ImageProviderRow[],
  apiKeys: ApiKeyRow[],
): ImageDraft {
  if (profile) {
    return {
      name: profile.name,
      // A legacy name opens on the provider that now answers to it (GOOGLE_IMAGEN → GOOGLE).
      provider: providerRow(providers, profile.provider)?.name ?? profile.provider,
      apiKeyId: profile.apiKeyId || '',
      baseUrl: profile.baseUrl || '',
      modelName: profile.modelName || '',
      parameters: profile.parameters || {},
      isDefault: profile.isDefault || false,
      isDangerousCompatible: profile.isDangerousCompatible || false,
    }
  }
  const preset = initialProvider ? providerRow(providersForKind(providers, 'image'), initialProvider) : undefined
  const provider = initialProvider ? preset?.name ?? initialProvider : 'OPENAI'
  const blank: ImageDraft = {
    name: '',
    provider,
    apiKeyId: '',
    baseUrl: '',
    modelName: initialProvider ? builtInModels(providers, provider)[0] ?? '' : 'dall-e-3',
    parameters: {},
    isDefault: false,
    isDangerousCompatible: false,
  }
  return withProviderChosen(blank, provider, { rows: providers, keys: apiKeys, fromCard: !!initialProvider })
}

/**
 * The options map with one key set. An empty box means "unset": storing ''
 * would send a blank string to a provider that reads the key's presence, not
 * its truthiness.
 */
export function withImageParameter(
  parameters: Record<string, unknown>,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const next = { ...parameters }
  if (value === undefined || value === '') {
    delete next[key]
  } else {
    next[key] = value
  }
  return next
}

/** The LoRA adapters an options map holds. */
export function imageLoras(parameters: Record<string, unknown> | undefined): ImageLoraSpec[] {
  return Array.isArray(parameters?.loras) ? (parameters.loras as ImageLoraSpec[]) : []
}

/** The options map with its LoRA adapters replaced; none leaves no key. */
export function withImageLoras(parameters: Record<string, unknown>, loras: ImageLoraSpec[]): Record<string, unknown> {
  const next = { ...parameters }
  if (loras.length === 0) {
    delete next.loras
  } else {
    next.loras = loras
  }
  return next
}
