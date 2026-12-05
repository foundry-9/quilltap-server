/**
 * Bounded-concurrency map.
 *
 * @module lib/utils/map-limited
 */

/**
 * Run `work` over `items`, at most `limit` at a time, keeping order: the
 * result at index `i` belongs to `items[i]` whichever finished first. A
 * `limit` below 1 runs one at a time. A rejection from `work` rejects the
 * whole map, so a caller that wants the rest to carry on catches inside
 * `work`.
 */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  const lanes = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  let next = 0;
  const runners = Array.from({ length: lanes }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await work(items[i], i);
    }
  });
  await Promise.all(runners);
  return out;
}
