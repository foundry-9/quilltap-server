/**
 * How long an outgoing connection waits on one address before trying the next.
 *
 * A host with both IPv4 and IPv6 addresses is dialled one address at a time,
 * and Node gives each 250 ms. The last address has no next one, so it is held
 * until `fetch`'s own 10-second connect limit. On a machine whose IPv6 route
 * is dead, one slow IPv4 handshake was enough to end up waiting on an IPv6
 * address that never answers, and the request failed with `fetch failed`.
 *
 * The setting is Node's process-wide default, so it covers every `fetch` and
 * socket in the process, a plugin's included. Each process that calls
 * providers sets it once as it starts: `server/main.ts` and the job child
 * (`lib/background-jobs/child/child-entry.ts`).
 */

import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { logger } from '@/lib/logger';

/**
 * Long enough for a slow handshake, short enough that three dead addresses
 * still leave most of `fetch`'s 10-second connect limit for the fourth.
 */
export const CONNECT_ATTEMPT_TIMEOUT_MS = 1_000;

/**
 * Raise this process's per-address connect timeout to
 * {@link CONNECT_ATTEMPT_TIMEOUT_MS}. A longer one, set through Node's
 * `--network-family-autoselection-attempt-timeout`, is kept.
 */
export function raiseConnectAttemptTimeout(): void {
  const previousMs = getDefaultAutoSelectFamilyAttemptTimeout();
  if (previousMs < CONNECT_ATTEMPT_TIMEOUT_MS) {
    setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_TIMEOUT_MS);
  }
  logger.debug('Connect attempt timeout settled', {
    context: 'raiseConnectAttemptTimeout',
    previousMs,
    timeoutMs: getDefaultAutoSelectFamilyAttemptTimeout(),
  });
}
