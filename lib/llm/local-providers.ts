/**
 * Local providers — the one answer to "does this provider run a model on the
 * user's own hardware?"
 *
 * A local provider costs nothing per token, is slower than a hosted one, and
 * serves whatever model the user has loaded rather than a catalogue with a
 * cheaper tier. Those three facts decide how background work is routed: local
 * profiles are preferred for it, given a longer deadline, priced at zero, and
 * never swapped for "the provider's cheapest model".
 *
 * It is *not* the answer to "does this provider need an API key?". A
 * llama-server may sit behind `--api-key`; ask `requiresApiKey` /
 * `acceptsApiKey` (`lib/plugins/provider-validation.ts`) for that, and never
 * skip a key lookup because a provider is local.
 *
 * `OPENAI_COMPATIBLE` is deliberately absent: it is a local runtime as often
 * as a hosted gateway, and nothing about the profile says which.
 *
 * Dependency-free on purpose, so both server and client code may import it.
 *
 * @module llm/local-providers
 */

/** Each local provider, and where its server listens by default. */
const LOCAL_PROVIDER_DEFAULT_BASE_URLS: Readonly<Record<string, string>> = {
  OLLAMA: 'http://localhost:11434',
  LLAMA_CPP: 'http://localhost:9931',
}

/** True when the provider runs models on the user's own hardware. */
export function isLocalProvider(provider: string | null | undefined): boolean {
  return !!provider && Object.hasOwn(LOCAL_PROVIDER_DEFAULT_BASE_URLS, provider.toUpperCase())
}

/**
 * Where a local provider's server listens when a profile leaves its base URL
 * blank; undefined for a provider that is not local.
 */
export function localProviderDefaultBaseUrl(provider: string | null | undefined): string | undefined {
  return isLocalProvider(provider) ? LOCAL_PROVIDER_DEFAULT_BASE_URLS[provider!.toUpperCase()] : undefined
}
