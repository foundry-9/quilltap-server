import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

/** A request's method and body, as JSON. */
export interface JsonRequest {
  method: 'POST' | 'PUT' | 'DELETE';
  /** Sent as JSON; leave it out for a request with no body. */
  body?: unknown;
  /** The request must survive the page (an unload). */
  keepalive?: boolean;
}

/**
 * A write from the character page. A refusal is thrown as an `Error` in the
 * server's words, else in `failure`; a dropped connection keeps its own.
 */
export async function characterRequest<T = unknown>(url: string, { method, body, keepalive }: JsonRequest, failure: string): Promise<T> {
  try {
    return await apiFetch<T>(url, {
      method,
      ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      ...(keepalive && { keepalive }),
    });
  } catch (error) {
    throw new Error(apiErrorMessage(error, failure), { cause: error });
  }
}
