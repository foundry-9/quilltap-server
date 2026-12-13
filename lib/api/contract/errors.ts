/**
 * The error body every API route answers with, and the one rule that turns a
 * body into the sentence a person reads.
 *
 * Routes build the body only through `errorResponse` / `categoryErrorResponse`
 * (`lib/api/responses.ts`). `error` is the sentence, except in the category
 * answers (`validationError`, the plugin route dispatcher's 404 and 405 and
 * its other failures, the retired pepper-vault 410), where `error` is a
 * category label and `message` carries the sentence. So a reader takes
 * `message` when it is there, else `error`.
 *
 * Every client reads a body through `errorSentence`: the web client by way of
 * `apiErrorMessage` (`lib/query/fetcher.ts`) and `fetchJson`
 * (`lib/fetch-helpers.ts`), the CLI through its generated core
 * (`lib/cli-core/index.ts`). `__tests__/unit/lib/api/error-body-cases.fixture.json`
 * holds both to the same answers.
 *
 * Pure, with no imports: the CLI's core bundles it, and the browser loads it.
 * Design: docs/developer/features/complete/refactor-4-17-api-contract.md §5.8.
 */

export interface ErrorResponse {
  /** Always present, never empty: the sentence, or a category label when `message` is present. */
  error: string;
  /** Present only when `error` is a category label; then it is the sentence a person reads. */
  message?: string;
  /** Machine data only (the Zod issues of a validation failure, a route's own data). */
  details?: unknown;
  /** A stable machine code, where a route has one (`EMBEDDING_FAILED`, the file-operation codes, …). */
  code?: string;
  /** On the unknown-action and action-required 400s: the actions the verb declares. */
  availableActions?: string[];
}

function sentenceOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * The sentence an error body carries: its `message`, else its `error`, else
 * `undefined` (not an object, or neither key holds a non-blank string).
 */
export function errorSentence(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  return sentenceOf(record.message) ?? sentenceOf(record.error);
}
