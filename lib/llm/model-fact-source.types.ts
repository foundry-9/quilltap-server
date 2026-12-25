/**
 * Where a fact about a model came from, as types alone: `model-catalog.ts`
 * re-exports them, and the browser reads them from here without the server
 * code behind it.
 *
 * @module llm/model-fact-source.types
 */

/** Where a value came from, shown beside it in the profile editor. */
export type ModelFactSourceKind =
  | 'observed'
  | 'provider-catalog'
  | 'plugin-table'
  | 'openrouter-public'
  | 'host-table'
  | 'derived'
  | 'estimated'
  | 'default'

export interface ModelFactSource {
  kind: ModelFactSourceKind
  /** Human-readable source, e.g. "NanoGPT's model catalog" */
  label: string
}
