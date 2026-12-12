/**
 * Share the call in flight per key.
 *
 * The one door for "a second caller for the same key joins the call already
 * running instead of starting another": a provider's model catalog, a learned
 * output ceiling, a chat's opening, a chat's context-summary fold.
 *
 * The rules:
 * - `run(key, call)` returns the promise in flight for `key` when there is
 *   one, and otherwise invokes `call` at once (synchronously) and shares its
 *   promise. A synchronous throw from `call` becomes a rejected promise.
 * - Every caller of a flight gets the same result or the same rejection.
 * - A flight is forgotten the moment it settles, success or failure: the next
 *   `run` for the key starts a fresh call. Nothing is cached; a caller that
 *   wants to keep the result puts it in a `createCache`.
 * - A rejection nobody awaits is not an unhandled rejection: the helper
 *   handles its own bookkeeping promise.
 * - `peek(key)` is the flight in flight for `key`, or undefined; it never
 *   starts one.
 * - `clear()` forgets every flight (tests, and after a plugin reload). A
 *   caller already waiting keeps its promise; the next `run` starts afresh,
 *   and a forgotten flight that settles later never removes its successor.
 * - The map is a process singleton under `single-flight.<name>`. A
 *   module-level `Map` is one per copy of the module, and Next.js evaluates a
 *   module once per server bundle (bug 235). `name` must be unique per family
 *   of keys.
 *
 * Pure and client-safe.
 *
 * @module utils/single-flight
 */

import { processSingleton } from '@/lib/utils/process-singleton';

export interface SingleFlight<T> {
  /** Join the call in flight for `key`, or start `call` and share it. */
  run(key: string, call: () => Promise<T>): Promise<T>;
  /** The call in flight for `key`, or undefined. Never starts one. */
  peek(key: string): Promise<T> | undefined;
  /** Forget every call in flight; callers already waiting keep their promise. */
  clear(): void;
}

/**
 * Make a single-flight for one family of keys. `name` must be unique per
 * family; two calls with the same name share one map of flights.
 */
export function createSingleFlight<T>(name: string): SingleFlight<T> {
  const flights = processSingleton(
    `single-flight.${name}`,
    () => new Map<string, Promise<unknown>>(),
  );

  return {
    run(key: string, call: () => Promise<T>): Promise<T> {
      const running = flights.get(key) as Promise<T> | undefined;
      if (running) return running;

      let flight: Promise<T>;
      try {
        flight = Promise.resolve(call());
      } catch (error) {
        flight = Promise.reject(error);
      }
      flights.set(key, flight);
      const forget = () => {
        if (flights.get(key) === flight) flights.delete(key);
      };
      void flight.then(forget, forget);
      return flight;
    },

    peek(key: string): Promise<T> | undefined {
      return flights.get(key) as Promise<T> | undefined;
    },

    clear(): void {
      flights.clear();
    },
  };
}
