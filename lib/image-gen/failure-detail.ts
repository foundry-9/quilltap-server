/**
 * How a failed image generation is described to the person who asked (#595).
 *
 * The provider's error is read by its shape — an HTTP status, an SDK error
 * name, a socket error code — never by matching a refusal's wording: whether
 * the provider *refused* is the Concierge's verdict, recorded on the route
 * trail (`outcome: 'refused'`, from `classifyRefusal`), and is taken from
 * there. Errors arrive wrapped (an `ImageGenerationError`'s `details`, a
 * failover error's `cause`), so the chain is walked.
 *
 * @module image-gen/failure-detail
 */

import { getErrorMessage } from '@/lib/error-utils'
import { withoutDiskPaths } from '@/lib/public-error-text'
import type { RouteAttempt } from '@/lib/schemas/chat.types'
import {
  IMAGE_FAILURE_SUMMARIES,
  type ImageFailureKind,
  type ImageGenerationFailure,
  type ImageGenerationStage,
} from './generation-record'

/** SDK error names that mean the call ran out of time. */
const TIMEOUT_NAMES = new Set(['APIConnectionTimeoutError', 'TimeoutError', 'AbortError', 'ConnectTimeoutError', 'HeadersTimeoutError'])
/** SDK error names that mean the provider was never reached. */
const UNREACHABLE_NAMES = new Set(['APIConnectionError', 'FetchError'])
/** Socket codes that mean the call ran out of time. */
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])
/** Socket codes that mean the provider was never reached. */
const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET'])

/** Every error in the chain: the error, then its `cause` / `details` / `error`, depth-limited. */
function errorChain(error: unknown): Array<Record<string, unknown>> {
  const chain: Array<Record<string, unknown>> = []
  let current: unknown = error
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const record = current as Record<string, unknown>
    if (chain.includes(record)) break
    chain.push(record)
    current = record.cause ?? record.details ?? record.error
  }
  return chain
}

function statusOf(record: Record<string, unknown>): number | undefined {
  for (const key of ['status', 'statusCode']) {
    const value = record[key]
    if (typeof value === 'number' && value >= 100 && value < 600) return value
  }
  const response = record.response as Record<string, unknown> | undefined
  if (response && typeof response.status === 'number') return response.status
  return undefined
}

/**
 * The kind of a provider failure, from the error's shape and the Concierge's
 * trail. A trail with a refusal and no answer is `refused`, whatever was
 * thrown after it.
 */
export function classifyImageFailure(error: unknown, trail?: readonly RouteAttempt[] | null): ImageFailureKind {
  if (trail && trail.some((attempt) => attempt.outcome === 'refused') && !trail.some((attempt) => attempt.outcome === 'answered')) {
    return 'refused'
  }
  for (const record of errorChain(error)) {
    const status = statusOf(record)
    if (status !== undefined) {
      if (status === 401 || status === 403) return 'bad-key'
      if (status === 408 || status === 504) return 'timeout'
      if (status === 429) return 'rate-limited'
      if (status >= 500) return 'provider-error'
      if (status >= 400) return 'rejected-request'
    }
    const name = typeof record.name === 'string' ? record.name : ''
    const code = typeof record.code === 'string' ? record.code : ''
    if (TIMEOUT_NAMES.has(name) || TIMEOUT_CODES.has(code)) return 'timeout'
    if (UNREACHABLE_NAMES.has(name) || UNREACHABLE_CODES.has(code)) return 'unreachable'
  }
  return 'unknown'
}

/** The innermost message in the chain: the provider's own words, not a wrapper's. */
export function innermostErrorMessage(error: unknown): string | undefined {
  const chain = errorChain(error)
  for (let i = chain.length - 1; i >= 0; i--) {
    const message = chain[i].message
    if (typeof message === 'string' && message.trim() !== '') return message.trim()
  }
  const message = getErrorMessage(error, '')
  return message.trim() !== '' ? message.trim() : undefined
}

/** Assemble the failure record answered beside the error sentence. */
export function describeImageFailure(input: {
  stage: ImageGenerationStage
  startedAt: number
  kind?: ImageFailureKind
  error?: unknown
  detail?: string
  trail?: readonly RouteAttempt[] | null
  now?: number
}): ImageGenerationFailure {
  const kind = input.kind ?? classifyImageFailure(input.error, input.trail)
  const detail = input.detail ?? (input.error !== undefined ? innermostErrorMessage(input.error) : undefined)
  return {
    stage: input.stage,
    kind,
    summary: IMAGE_FAILURE_SUMMARIES[kind],
    ...(detail ? { detail: withoutDiskPaths(detail) } : {}),
    durationMs: Math.max(0, (input.now ?? Date.now()) - input.startedAt),
    profilesTried: Math.max(1, input.trail?.length ?? 1),
  }
}
