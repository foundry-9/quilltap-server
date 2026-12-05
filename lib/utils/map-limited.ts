/**
 * Bounded-concurrency map.
 *
 * Built on the call gate, so a list mapped here and calls handed to a gate
 * follow one set of rules for how many run at once and in what order.
 *
 * @module lib/utils/map-limited
 */

import { createCallGate } from '@/lib/utils/call-gate'

/**
 * Run `work` over `items`, at most `limit` at a time, keeping order: the
 * result at index `i` belongs to `items[i]` whichever finished first. A
 * `limit` below 1 runs one at a time. Items start in list order.
 *
 * A rejection from `work` rejects the whole map, and no item that has not yet
 * started is started after it (those already running finish on their own).
 * A caller that wants the rest to carry on catches inside `work`.
 */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const gate = createCallGate(limit)
  let failed = false
  return Promise.all(
    items.map((item, index) =>
      gate.run(async () => {
        // The map has already rejected; its result is no longer wanted, so
        // the item is not started. (The value is never read.)
        if (failed) return undefined as R
        try {
          return await work(item, index)
        } catch (error) {
          failed = true
          throw error
        }
      }),
    ),
  )
}
