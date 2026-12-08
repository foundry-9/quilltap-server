/**
 * Remember a value for a while, by key.
 *
 * The one door for a small in-memory cache: compiled patterns, rendered
 * diagrams, composed collages, classifier verdicts, frozen memory archives.
 *
 * The rules:
 * - One eviction policy, least recently used. A `get` hit and a `set` make
 *   the key the most recent; beyond `maxEntries` the least recent go first.
 *   `peek` reads without touching the order.
 * - `ttlMs` is a number or a function of the value, read when the value is
 *   set ("success 12 h, failure 5 min"). An entry is expired once more than
 *   its ttl has passed since its `set`; `get` and `peek` answer undefined for
 *   it and drop it. A ttl of zero or less means "do not keep this value": the
 *   `set` drops any entry for the key and stores nothing. No `ttlMs` means
 *   entries never expire.
 * - `size` counts the live entries. `keys()` lists them, least recent first,
 *   as a snapshot that is safe to delete from while walking.
 * - Undefined is "absent"; store null, not undefined, to remember a miss.
 * - The map is a process singleton under `cache.<name>`. A module-level `Map`
 *   is one per copy of the module, and Next.js evaluates a module once per
 *   server bundle (bug 235). `name` must be unique per cache; the options are
 *   the creating call's own.
 *
 * Pure and client-safe.
 *
 * @module utils/cache
 */

import { processSingleton } from '@/lib/utils/process-singleton';

export interface Cache<V> {
  /** The value, or undefined when absent or expired. A hit makes the key the most recent. */
  get(key: string): V | undefined;
  /** The value, or undefined when absent or expired. Leaves the order alone. */
  peek(key: string): V | undefined;
  /** Store `value` as the most recent entry, evicting the least recent beyond the bound. */
  set(key: string, value: V): void;
  delete(key: string): void;
  clear(): void;
  /** The live keys, least recently used first; a snapshot. */
  keys(): string[];
  /** How many live entries the cache holds. */
  readonly size: number;
}

export interface CacheOptions<V> {
  /** The least recently used entry is evicted beyond this many. */
  maxEntries?: number;
  /** How long an entry lives, in milliseconds, fixed or per value. */
  ttlMs?: number | ((value: V) => number);
}

interface Entry<V> {
  value: V;
  /** `Date.now()` past which the entry is expired; Infinity for never. */
  expiresAt: number;
}

/**
 * Make a cache. `name` must be unique per cache; two calls with the same name
 * share one map of entries.
 */
export function createCache<V>(name: string, options: CacheOptions<V> = {}): Cache<V> {
  const entries = processSingleton(
    `cache.${name}`,
    () => new Map<string, Entry<unknown>>(),
  ) as Map<string, Entry<V>>;
  const { maxEntries, ttlMs } = options;

  function live(key: string): Entry<V> | undefined {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  }

  function dropExpired(): void {
    if (ttlMs === undefined) return;
    const now = Date.now();
    for (const [key, entry] of entries) {
      if (now > entry.expiresAt) entries.delete(key);
    }
  }

  return {
    get(key: string): V | undefined {
      const entry = live(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },

    peek(key: string): V | undefined {
      return live(key)?.value;
    },

    set(key: string, value: V): void {
      entries.delete(key);
      const ttl = typeof ttlMs === 'function' ? ttlMs(value) : ttlMs;
      if (ttl !== undefined && !(ttl > 0)) return;
      entries.set(key, { value, expiresAt: ttl === undefined ? Infinity : Date.now() + ttl });
      if (maxEntries !== undefined && entries.size > maxEntries) {
        dropExpired();
        while (entries.size > maxEntries) {
          const oldest = entries.keys().next().value;
          if (oldest === undefined) break;
          entries.delete(oldest);
        }
      }
    },

    delete(key: string): void {
      entries.delete(key);
    },

    clear(): void {
      entries.clear();
    },

    keys(): string[] {
      dropExpired();
      return [...entries.keys()];
    },

    get size(): number {
      dropExpired();
      return entries.size;
    },
  };
}
