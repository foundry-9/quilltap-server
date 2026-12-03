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
 * Where a local server listens by default is the plugin manifest's
 * `baseUrlDefault` (`getDefaultBaseUrl`, `lib/plugins/provider-validation.ts`),
 * not restated here.
 *
 * @module llm/local-providers
 */

/** The providers that run models on the user's own hardware. */
const LOCAL_PROVIDERS: ReadonlySet<string> = new Set(['OLLAMA', 'LLAMA_CPP'])

/** True when the provider runs models on the user's own hardware. */
export function isLocalProvider(provider: string | null | undefined): boolean {
  return !!provider && LOCAL_PROVIDERS.has(provider.toUpperCase())
}
