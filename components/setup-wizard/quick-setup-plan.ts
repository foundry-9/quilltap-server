/**
 * The decisions Quick Setup makes on the operator's behalf, kept pure so they
 * can be tested without a page: which stored key stands for a provider, which
 * providers it offers a key field for, and which memory-search option it
 * starts on.
 *
 * @module components/setup-wizard/quick-setup-plan
 */

import type { EmbeddingConfig, ProviderInfo } from './useProviderWizardState'
import type { StoredApiKey } from './wizard-api'

/** The Built-in (TF-IDF) choice in the memory-search list. */
export const BUILTIN_EMBEDDING_VALUE = 'BUILTIN'

export interface EmbeddingOption {
  /** The `<select>` value: `BUILTIN`, or the provider and model joined. */
  value: string
  label: string
  /** Null for Built-in: first run already made that profile the default. */
  config: EmbeddingConfig | null
}

/**
 * Quick Setup asks for nothing but a key, so it offers the providers a key is
 * all it takes to reach. One that needs an address (Ollama, llama.cpp, an
 * OpenAI-compatible server) belongs to the full wizard.
 */
export function quickSetupProviders(providers: readonly ProviderInfo[]): ProviderInfo[] {
  return providers.filter(
    (p) => p.configRequirements.requiresApiKey && !p.configRequirements.requiresBaseUrl
  )
}

/** The first active stored key of each provider, by provider id. */
export function firstActiveKeyByProvider(keys: readonly StoredApiKey[]): Record<string, string> {
  const byProvider: Record<string, string> = {}
  for (const key of keys) {
    if (key.isActive && !byProvider[key.provider]) byProvider[key.provider] = key.id
  }
  return byProvider
}

/** One memory-search option per embedding model of a provider. */
export function embeddingOptionsFor(
  provider: ProviderInfo,
  models: ReadonlyArray<{ id: string; name: string; dimensions: number }>
): EmbeddingOption[] {
  return models.map((model) => ({
    value: `${provider.id}::${model.id}`,
    label: `${provider.displayName} — ${model.name}`,
    config: { provider: provider.id, model: model.id, dimensions: model.dimensions || undefined },
  }))
}

/**
 * The memory-search option Quick Setup starts on: the first model of the
 * first provider with a key that offers embeddings (a provider lists its
 * usual model first), otherwise Built-in.
 */
export function defaultEmbeddingValue(options: readonly EmbeddingOption[]): string {
  return options[0]?.value ?? BUILTIN_EMBEDDING_VALUE
}
