/**
 * Parse stored JSON with a fallback, once, the same way everywhere.
 *
 * Refactor 4.17 spec §5.6. For JSON the application wrote itself (a column, a
 * settings file, a cached blob), where a missing or damaged value should read
 * as a default rather than throw. JSON a model wrote goes through
 * `parseLLMJson` (`lib/llm/llm-json.ts`) instead. Client-safe.
 *
 * Named to stay clear of `safeJsonParse` in `lib/fetch-helpers.ts`, which
 * reads a `Response`.
 */

/**
 * `raw` parsed, or `fallback` when `raw` is `null`, `undefined` or `''`, when
 * it is not valid JSON, or when `guard` is given and rejects the parsed value.
 */
export function parseJsonOr<T>(
  raw: string | null | undefined,
  fallback: T,
  guard?: (value: unknown) => value is T,
): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (guard && !guard(value)) return fallback;
  return value as T;
}
