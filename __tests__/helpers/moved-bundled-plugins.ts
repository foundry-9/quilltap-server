/**
 * The bundled plugins moved onto the contract-1 plugin SDK
 * (refactor-4-17-first-party-plugins.md §6, Phases 6–10). Each batch adds its
 * plugins here; since Phase 10 the list is all seventeen.
 *
 * A moved plugin imports `@quilltap/plugin-sdk` names only, bundles nothing
 * the host lends, carries the contract stamp in its manifest, and takes its
 * call budgets from the SDK's table. `bundled-plugin-sdk-imports.test.ts` and
 * `plugin-call-budgets-guard.test.ts` hold them to it, and the first also
 * holds this list equal to the stamped manifests in the tree.
 */
export const MOVED_BUNDLED_PLUGINS: readonly string[] = [
  // Phase 6 (batch A)
  'qtap-plugin-builtin-embeddings',
  'qtap-plugin-default-system-prompts',
  'qtap-plugin-search-brave',
  'qtap-plugin-search-serper',
  // Phase 7 (batch B)
  'qtap-plugin-curl',
  'qtap-plugin-mcp',
  // Phase 8 (batch C)
  'qtap-plugin-llamacpp',
  'qtap-plugin-ollama',
  // Phase 9 (batch D)
  'qtap-plugin-deepseek',
  'qtap-plugin-nanogpt',
  'qtap-plugin-openai-compatible',
  'qtap-plugin-z-ai',
  // Phase 10 (batch E)
  'qtap-plugin-anthropic',
  'qtap-plugin-google',
  'qtap-plugin-grok',
  'qtap-plugin-openai',
  'qtap-plugin-openrouter',
]
