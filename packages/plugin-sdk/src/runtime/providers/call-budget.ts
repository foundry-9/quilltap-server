/**
 * Call budgets: how long a provider call other than a chat turn may take.
 *
 * A chat turn carries its own budget (`LLMParams.requestTimeoutMs`, see
 * `request-budget.ts`). Every other call a provider plugin makes — a key
 * check, a model list, an embedding, an image, a web search, an image
 * download, a moderation check — takes its budget from the one table here, by kind, so a provider
 * that accepts the connection and then goes quiet fails after a known time
 * instead of the SDK's ten minutes per attempt, or for ever on a bare
 * `fetch`.
 *
 * A budget is a ceiling for the whole call, not an allowance per attempt, so
 * an SDK client built with {@link sdkCallOptions} does not retry. A failed
 * background call (an embedding job) is retried by the host's job queue.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/call-budget
 */

/** The kinds of non-chat provider call, each with its own budget. */
export type CallKind = 'keyCheck' | 'modelList' | 'embedding' | 'image' | 'search' | 'imageDownload' | 'moderation';

/**
 * The budget of each kind of call, in milliseconds.
 *
 * - `keyCheck` (`validateApiKey`) and `modelList` (model lists, catalogs,
 *   image model lists): 15 s.
 * - `embedding` (one text or a batch): 120 s, which covers a local server.
 * - `image` (generation): 300 s.
 * - `search`: 30 s.
 * - `imageDownload` (fetching a generated image by URL): 60 s.
 * - `moderation` (a moderation plugin's `moderate`, and a key check that
 *   makes a moderation call): 15 s. The host awaits moderation inline and
 *   sets no deadline of its own. From SDK 1.2.0.
 */
export const CALL_BUDGETS_MS: Readonly<Record<CallKind, number>> = Object.freeze({
  keyCheck: 15_000,
  modelList: 15_000,
  embedding: 120_000,
  image: 300_000,
  search: 30_000,
  imageDownload: 60_000,
  moderation: 15_000,
});

/**
 * The budget for one call of this kind, in milliseconds.
 *
 * @param kind - What the call does
 * @param overrideMs - A shorter budget the plugin wants instead (a local
 *   server's metadata call, say). It is used only when it is a positive
 *   number below the table's; the table's budget is the ceiling.
 * @returns The budget in milliseconds
 */
export function callBudgetMs(kind: CallKind, overrideMs?: number): number {
  const budget = CALL_BUDGETS_MS[kind];
  if (budget === undefined) {
    throw new Error(`Unknown call kind: ${String(kind)}`);
  }
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.min(overrideMs, budget);
  }
  return budget;
}

/** One signal that aborts when any of the given ones does. */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const withAny = AbortSignal as typeof AbortSignal & { any?: (signals: AbortSignal[]) => AbortSignal };
  if (typeof withAny.any === 'function') return withAny.any(signals);

  // Node 18 has no AbortSignal.any.
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
  }
  const onAbort = (event: Event) => {
    const source = event.target as AbortSignal;
    controller.abort(source.reason);
    for (const signal of signals) signal.removeEventListener('abort', onAbort);
  };
  for (const signal of signals) signal.addEventListener('abort', onAbort);
  return controller.signal;
}

/**
 * An abort signal for a `fetch` of this kind: it fires when the kind's budget
 * has passed, or when `outer` (the caller's own signal) fires, whichever is
 * first. The budget covers the whole exchange, body included.
 *
 * @param kind - What the call does
 * @param outer - The caller's signal, if it has one
 * @param overrideMs - A shorter budget the plugin wants instead, as for
 *   {@link callBudgetMs}; the table's budget is the ceiling
 * @returns The signal to pass as `fetch`'s `signal`
 */
export function callSignal(kind: CallKind, outer?: AbortSignal, overrideMs?: number): AbortSignal {
  const timeout = AbortSignal.timeout(callBudgetMs(kind, overrideMs));
  return outer ? anySignal([outer, timeout]) : timeout;
}

/**
 * Client options for an SDK call of this kind (the OpenAI and Anthropic SDKs
 * take `timeout` and `maxRetries`): the kind's budget, and no retries, since
 * the budget is a ceiling for the whole call.
 *
 * @param kind - What the call does
 * @returns `timeout` and `maxRetries` to spread into the client's options
 */
export function sdkCallOptions(kind: CallKind): { timeout: number; maxRetries: 0 } {
  return { timeout: callBudgetMs(kind), maxRetries: 0 };
}
