/**
 * A provider SDK call to a server that accepts the connection and never
 * answers. It fails only the way the SDK itself would: once `timeoutMs` has
 * passed on each of `attempts` tries, or never when the timeout is not finite.
 *
 * The result is both a promise and an async iterable, like the SDKs' paged
 * list calls (`for await (const m of client.models.list())`).
 */
export function mockHangingSdkCall(timeoutMs: number, attempts: number): Promise<never> & AsyncIterable<never> {
  const pending = new Promise<never>((_resolve, reject) => {
    if (!Number.isFinite(timeoutMs)) return
    setTimeout(() => reject(new Error('Request timed out.')), timeoutMs * attempts)
  })
  return Object.assign(pending, {
    async *[Symbol.asyncIterator](): AsyncGenerator<never> {
      await pending
    },
  })
}
