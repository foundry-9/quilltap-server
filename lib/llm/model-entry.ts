/**
 * Model lookup by name: the one rule for finding a model in a list.
 *
 * Every reader of a model table (the plugin's static table, the provider's
 * live catalog, the host's per-model tables) finds the profile's model with
 * {@link findModelEntry}. There is no substring matching anywhere: a name
 * either is an entry, or (by the rules below) names one, or is not in the
 * list. Pure, with no imports, so synchronous readers and client-safe code
 * can use it.
 *
 * Design: docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.11.
 *
 * @module llm/model-entry
 */

/**
 * A model id without Ollama's default tag: `name:latest` is the model `name`.
 * Only `:latest` is dropped — `mistral:7b` is not `mistral`, and the two can
 * differ in what they support.
 */
export function withoutLatestTag(id: string): string {
  return id.endsWith(':latest') ? id.slice(0, -':latest'.length) : id
}

/** One model under two names: Ollama lists the model `name` as `name:latest`. */
export function sameModel(a: string, b: string): boolean {
  return withoutLatestTag(a) === withoutLatestTag(b)
}

/**
 * Find a model in a list by the id a profile names: exact, then
 * case-insensitive, then case-insensitive with `:latest` read as no tag
 * (`mistral` ≡ `mistral:latest`), then the part after a `vendor/` prefix when
 * exactly one entry has it.
 */
export function findModelEntry<T extends { id: string }>(models: readonly T[], modelName: string): T | undefined {
  const exact = models.find(m => m.id === modelName)
  if (exact) return exact

  const wanted = modelName.trim().toLowerCase()
  const folded = models.find(m => m.id.toLowerCase() === wanted)
  if (folded) return folded

  const wantedUntagged = withoutLatestTag(wanted)
  const untagged = models.find(m => withoutLatestTag(m.id.toLowerCase()) === wantedUntagged)
  if (untagged) return untagged

  const bare = (id: string) => {
    const lower = withoutLatestTag(id.toLowerCase())
    return lower.slice(lower.lastIndexOf('/') + 1)
  }
  const wantedBare = bare(wanted)
  const byBare = models.filter(m => bare(m.id) === wantedBare)
  return byBare.length === 1 ? byBare[0] : undefined
}
