/**
 * What an embedding failure means for the text it happened to. The one judge
 * of the question: whoever decides whether to drop, wait or try again asks
 * {@link embeddingFailureKind}, and never reads the message itself.
 *
 * Pure; safe anywhere.
 *
 * @module embedding/failure-kind
 */

import { getErrorMessage } from '@/lib/error-utils'

/**
 *  - `permanent`: the same text will fail again (too long, empty, or a model
 *    that answers it with NaN or infinite numbers).
 *  - `not-set-up`: nothing can be embedded until the operator, or the first
 *    vocabulary fit, has set embedding up (no profile, no key, unfitted).
 *  - `passing`: anything else (a timeout, a refused connection, a failed
 *    read, or a 200 answer that holds no embedding, such as a gateway's error
 *    body). The same text may well be embedded later.
 */
export type EmbeddingFailureKind = 'permanent' | 'not-set-up' | 'passing'

const PERMANENT: readonly RegExp[] = [
  // The word, for a model that answered with NaN vectors ("json: unsupported
  // value: NaN"). Not the letters: a provider's name can hold them (NanoGPT),
  // and so can "maintenance", and those failures are passing ones.
  /\bnan\b/,
  /non-finite/,
  /exceeds the (available )?context (length|size|window)/,
  /maximum context length/,
  // llama-server, for a text longer than its batch.
  /too large to process/,
  // An embedding job's own two refusals, as `embedding_status.error` keeps them.
  /\boversize\b/,
  /\bempty input\b/,
  /dimension mismatch/,
]

/** What `embedding-service.ts` says when there is nothing to embed with. */
const NOT_SET_UP: readonly RegExp[] = [
  /no embedding profile configured/,
  /embedding profile .* not found/,
  /no api key found for/,
  /not yet fitted/,
]

/** The kind of an embedding failure, from its error or from the message stored of one. */
export function embeddingFailureKind(error: unknown): EmbeddingFailureKind {
  const message = getErrorMessage(error).toLowerCase()
  if (PERMANENT.some((pattern) => pattern.test(message))) return 'permanent'
  if (NOT_SET_UP.some((pattern) => pattern.test(message))) return 'not-set-up'
  return 'passing'
}
