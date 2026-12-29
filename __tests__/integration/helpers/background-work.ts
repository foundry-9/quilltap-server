/**
 * Waiting for work a door starts and does not wait for: the refresh of the
 * index after a write or a move (`runDetached('document-reindex')`), a store's
 * watcher settling after a change to its settings.
 *
 * Nothing says how long that takes. A fixed sleep before an assertion that it
 * was done passes on an idle machine and fails on a loaded one, so such a test
 * waits with {@link until} for what it asserts next.
 */

import { operationsOpenSince } from '@/lib/process/open-operations';

const POLL_MS = 25;
const TIME_LIMIT_MS = 10_000;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Wait until `check` answers true, for at most `timeoutMs`. It does not throw
 * when the time runs out: the assertion after it then fails with its own
 * message.
 */
export async function until(check: () => boolean | Promise<boolean>, timeoutMs = TIME_LIMIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check()) && Date.now() < deadline) await sleep(POLL_MS);
}

/**
 * Give work that should not have started, or should have changed nothing, time
 * to do its harm before the test asserts that none was done. There is no
 * condition to wait for, so this is a fixed sleep. On a loaded machine it may be
 * too short, which can only let a wrong pass through, never cause a wrong
 * failure. Where the work also does something the test asserts, wait for that
 * first with {@link until}.
 */
export const letStrayRefreshLand = () => sleep(250);

/**
 * Wait until no refresh of the index is running, whatever it does: before a
 * test's folder is removed, or before a step that must not meet one.
 */
export const letRefreshesEnd = () => until(() => !operationsOpenSince(Infinity).includes('document-reindex'));
