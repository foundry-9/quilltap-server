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

/**
 * Other words for a text that is too long, as OpenAI-compatible servers, Google
 * and Hugging Face say it. The same words are said of how much may be asked in a
 * time ({@link ABOUT_A_RATE}), which passes.
 */
const TOO_LONG: readonly RegExp[] = [
  /\bmaximum input (length|size)\b/,
  // "Input string is too long", "the input you provided is too long"; not a queue
  // of inputs, nor a wait for one.
  /\binputs?( text)?\b(?!.{0,40}\b(took|queue|waiting)\b)(.{0,40}\bis)? too long\b/,
  /\binputs?\b.{0,40}\btoo many tokens\b/,
  /\binputs?\b.{0,40}\bmust have less than \d+ tokens\b/,
  /\btoo many tokens and does not fit into the model's context window\b/,
  /\b\d+ tokens, exceeding max \d+ tokens\b/,
  /\brequest entity too large\b/,
  /\binput token count\b.{0,40}\bexceeds the maximum number of tokens\b/,
]
const ABOUT_A_RATE = /\b429\b|rate.?limit|too many requests|quota|per (second|minute|hour|day)|please wait|try again/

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
  if (TOO_LONG.some((pattern) => pattern.test(message)) && !ABOUT_A_RATE.test(message)) return 'permanent'
  if (NOT_SET_UP.some((pattern) => pattern.test(message))) return 'not-set-up'
  return 'passing'
}
