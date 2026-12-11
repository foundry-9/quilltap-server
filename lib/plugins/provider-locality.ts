/**
 * Which providers run models on the user's own hardware — the source of the
 * provider catalogue's `runsLocally` fact, and of `isLocalProvider`
 * (`lib/llm/local-providers.ts`), which reads the catalogue's fact through
 * here.
 *
 * Until the plugin manifest's `runsLocally` is read (profile-kernel spec
 * Phase 13) the answer is the host's own set, by provider name, ignoring
 * case. It imports nothing, so the modules that ask before the catalogue can
 * be reached (the output ceiling, which the provider registry wraps around
 * every text provider) and before plugins have loaded get the same answer.
 *
 * @module plugins/provider-locality
 */

/**
 * The providers that run models on the user's own hardware.
 * `OPENAI_COMPATIBLE` is deliberately absent: it is a local runtime as often
 * as a hosted gateway, and nothing about the profile says which.
 */
const HOST_LOCAL_PROVIDERS: ReadonlySet<string> = new Set(['OLLAMA', 'LLAMA_CPP'])

/** True when the provider runs models on the user's own hardware. */
export function providerRunsLocally(provider: string | null | undefined): boolean {
  return !!provider && HOST_LOCAL_PROVIDERS.has(provider.toUpperCase())
}
