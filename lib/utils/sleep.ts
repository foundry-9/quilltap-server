/**
 * Async sleep — resolves after `ms` milliseconds. Suitable for request-path
 * code and any async control flow that already awaits.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Synchronous sleep. Blocks the thread for at least `ms` milliseconds without
 * spinning a core (`Atomics.wait` on a private buffer nobody notifies). It
 * still blocks the event loop, so reserve it for startup or off-request-path
 * code where converting the caller to async isn't worth the ripple. Zero,
 * a negative `ms` or `NaN` returns at once.
 */
export function sleepSync(ms: number): void {
  if (!(ms > 0)) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * How many messages of one chat a pass reads, plans or rewrites before it lets
 * the event loop turn ({@link yieldToEventLoop}). Planning is pure work and
 * every read and write is a synchronous SQLite call, so a pass that never
 * yields inside a chat holds the whole server until a very large chat is done.
 */
export const MESSAGES_PER_TURN = 50

/**
 * Let the event loop turn once before going on. A loop whose every `await`
 * is a synchronous SQLite call resolves in microtasks alone and never gives
 * timers, I/O or other requests a turn: a long one starves the server (a
 * Stop request cannot arrive, log lines and IPC pile up unsent). Await this
 * between records in such a loop.
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}
