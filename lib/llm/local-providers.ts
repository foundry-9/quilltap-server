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
 * Where a local server listens by default is the plugin manifest's
 * `baseUrlDefault` (`getDefaultBaseUrl`, `lib/plugins/provider-validation.ts`),
 * not restated here.
 *
 * The answer is the provider catalogue's `runsLocally` fact — the plugin
 * manifest's `providerConfig.runsLocally`, read from every installed plugin's
 * manifest at the plugin scan whether the plugin is switched on or not — taken
 * from its source (`lib/plugins/provider-locality.ts`) rather than the
 * catalogue module, which sits above the provider registry and so above this
 * module's readers.
 *
 * @module llm/local-providers
 */

import { providerRunsLocally } from '@/lib/plugins/provider-locality'

/** True when the provider runs models on the user's own hardware. */
export function isLocalProvider(provider: string | null | undefined): boolean {
  return providerRunsLocally(provider)
}
