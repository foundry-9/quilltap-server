/**
 * What this process is doing right now, by name.
 *
 * The event loop's monitor (`lib/process/event-loop-delay.ts`) can tell that
 * something held the one thread, and not what. So work that could hold it is
 * marked open under a label while it runs, and a held loop is reported with
 * the labels that were open. Marked here, at the door each kind of work goes
 * through: an API request (`route()` in `server/app.ts`), a run the lock can
 * stop, which every response stream and every piece of detached work is
 * (`lib/process/stoppable-runs.ts`), a scheduler's run and each maintenance
 * sweep (`lib/background-jobs/`), a start-up phase
 * (`lib/startup/phases/runner.ts`), what the server does for the job child
 * (applying a job's writes, the work after its commit and answering its
 * requests: `lib/background-jobs/host/`), the folder watchers and the follow-up
 * to changes in a database store (`lib/mount-index/watcher.ts`,
 * `lib/files/recursive-watcher.ts`), and a periodic WAL checkpoint
 * (`database-protection.ts`). Work that waits for its turn is not open.
 *
 * A label is a fixed name: a method and a route pattern, a job type, a phase
 * id. Never put an id, a path, a query string or anything a person wrote in
 * one, since labels are logged and printed in the Almanack.
 *
 * Apart from the monitor because the start-up phase runner imports this, and
 * nothing may load the logger before the database key is provisioned. So this
 * module imports only `processSingleton`.
 *
 * @module process/open-operations
 */

import { processSingleton } from '@/lib/utils/process-singleton'

interface OpenOperation {
  readonly label: string
  /** `performance.now()` when it was opened. */
  readonly openedAt: number
}

const state = processSingleton('process.openOperations', () => ({
  open: new Set<OpenOperation>(),
  /**
   * What has closed since the monitor last looked, kept only while it runs. A
   * hold that ends its own operation closes it before any timer can fire, so
   * the open ones alone would leave out the one that did it.
   */
  closed: [] as Array<{ operation: OpenOperation; closedAt: number }>,
  keepClosed: false,
}))

/**
 * Mark work as open under `label` until the returned function is called, for
 * work that has no single function to wrap. Calling it again does nothing.
 */
export function openOperation(label: string): () => void {
  const operation: OpenOperation = { label, openedAt: performance.now() }
  state.open.add(operation)
  return () => {
    if (!state.open.delete(operation)) return
    if (state.keepClosed) state.closed.push({ operation, closedAt: performance.now() })
  }
}

/** Mark `work` as open under `label` until it settles, whichever way it does. */
export async function runOperation<T>(label: string, work: () => Promise<T>): Promise<T> {
  const close = openOperation(label)
  try {
    return await work()
  } finally {
    close()
  }
}

/** The labels open at any moment since `since` (`performance.now()`), longest open first, each once. */
export function operationsOpenSince(since: number): string[] {
  const operations = [...state.open]
  for (const { operation, closedAt } of state.closed) {
    if (closedAt >= since) operations.push(operation)
  }
  operations.sort((a, b) => a.openedAt - b.openedAt)
  return [...new Set(operations.map((operation) => operation.label))]
}

/** Drop what has closed so far, and say whether to keep what closes from now on. For the monitor only. */
export function forgetClosedOperations(keepClosed: boolean): void {
  state.closed.length = 0
  state.keepClosed = keepClosed
}
