/**
 * One at a time per key.
 *
 * The one door for "run this after every earlier call for the same key has
 * finished": per-key upserts (#207), read-modify-write of a JSON field or a
 * document, a draft's operations, a queue of renders. A single-key queue
 * passes a constant key.
 *
 * The rules:
 * - The next caller runs after its predecessor settles, success or failure; a
 *   failed call never jams the key. Each caller gets its own `fn`'s result or
 *   rejection, never a predecessor's.
 * - Different keys run in parallel.
 * - The entry for a key is deleted when the call that finished was its tail,
 *   so the map is empty when no work is pending.
 * - `fn` must never re-enter the same key: it would wait on itself.
 * - The map is a process singleton under `keyed-lock.<name>`. A module-level
 *   `Map` is one lock per copy of the module, and Next.js evaluates a module
 *   once per server bundle (bug 235). `name` must be unique per family of
 *   keys.
 *
 * Pure and client-safe.
 *
 * @module utils/keyed-lock
 */

import { processSingleton } from '@/lib/utils/process-singleton';

/** Runs `fn` after every earlier call for `key` has settled. */
export type KeyedLock = <T>(key: string, fn: () => Promise<T>) => Promise<T>;

/**
 * Make a lock for one family of keys. `name` must be unique per family; two
 * calls with the same name share one lock.
 */
export function createKeyedLock(name: string): KeyedLock {
  const tails = processSingleton(
    `keyed-lock.${name}`,
    () => new Map<string, Promise<unknown>>(),
  );

  return function runLocked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = tails.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    tails.set(key, next);
    void next
      .catch(() => {})
      .finally(() => {
        if (tails.get(key) === next) tails.delete(key);
      });
    return next;
  };
}
