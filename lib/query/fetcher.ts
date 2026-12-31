/**
 * Shared fetcher for TanStack Query.
 *
 * Throws on non-2xx (carrying `status` + parsed `info`) so components can
 * branch on `error.status`. Use as
 * `queryFn: ({ signal }) => apiFetch<T>(url, { signal })` so
 * TanStack's cancellation `AbortSignal` is forwarded and in-flight reads abort
 * when a query is no longer observed.
 */

import { errorSentence } from '@/lib/api/contract/errors'

export class ApiFetchError extends Error {
  status: number
  info?: unknown

  constructor(message: string, status: number, info?: unknown) {
    super(message)
    this.name = 'ApiFetchError'
    this.status = status
    this.info = info
  }
}

export async function apiFetch<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    let info: unknown = undefined
    try {
      info = await res.json()
    } catch {
      // response body wasn't JSON
    }
    throw new ApiFetchError(
      `Request to ${url} failed: ${res.status} ${res.statusText}`,
      res.status,
      info
    )
  }
  // 204 No Content (and other empty bodies) have nothing to parse.
  if (res.status === 204) {
    return undefined as T
  }
  return res.json() as Promise<T>
}

/**
 * Whether a document store refused a write because it is frozen or being converted
 * (`StoreShutError`). A 409, like the one for a file or a draft that somebody else
 * changed: a surface that reads a 409 as that asks here first, and shows the refusal's
 * own sentence, which names the store.
 */
export function isStoreShutAnswer(err: unknown): boolean {
  return err instanceof ApiFetchError && (err.info as { storeShut?: unknown } | null | undefined)?.storeShut === true
}

/**
 * Pull a human-readable message out of a thrown value.
 *
 * An `ApiFetchError`'s parsed `info` is the server's error body, read by the
 * one rule, `errorSentence` (`@/lib/api/contract/errors`): its `message` when
 * present (the body is then a category answer, such as a validation failure,
 * whose `error` is only "Validation error"), else its `error`. A body that
 * held no sentence (an empty or non-JSON answer) falls back to the caller's
 * `fallback` — which is where each surface says what it could not do — rather
 * than to the error's own "Request to <url> failed: 500" text, which is for
 * logs. Any other `Error` keeps its own message, and a non-Error gets the
 * `fallback`.
 */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiFetchError) return errorSentence(err.info) ?? fallback
  if (err instanceof Error) return err.message
  return fallback
}
