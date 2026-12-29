/**
 * Coalesce repeated requests for the same idempotent pass, per key: at most
 * one run in progress and one queued behind it. A request made while a run is
 * in progress joins the queued run (which starts after the current one, so it
 * sees whatever the request was made for); a request made while a run is
 * already queued joins that one. N requests made at once cost two runs, not
 * N. A steady stream of requests is another matter: each one that arrives
 * after the queued run has started queues the next, so the passes run back
 * to back for as long as the stream lasts — up to one per request. This
 * bounds how many run at once, not how many run, so the pass itself must
 * stay cheap (count in SQL; never build a row per record of the store).
 *
 * Only for a pass whose result depends on the state it reads when it starts
 * and not on who asked (a store-wide embedding sweep, a stats refresh). The
 * state is a {@link processSingleton}: a module evaluated once per bundle
 * must still coalesce with the other bundle's copy.
 *
 * Every run is counted as deferred work (`lib/process/deferred-work.ts`), since
 * its callers often do not wait for it: a shutdown and a lock do.
 *
 * @module utils/coalesce-by-key
 */

import { trackWork } from '@/lib/process/deferred-work';
import { processSingleton } from '@/lib/utils/process-singleton';

interface KeyState {
  running: Promise<unknown> | null;
  queued: Promise<unknown> | null;
}

/** Make a coalescer for one family of passes. `name` must be unique per family. */
export function createKeyedCoalescer(name: string) {
  const states = processSingleton(`coalesce-by-key.${name}`, () => new Map<string, KeyState>());

  return function coalesce<T>(key: string, run: () => Promise<T>): Promise<T> {
    let state = states.get(key);
    if (!state) {
      state = { running: null, queued: null };
      states.set(key, state);
    }
    const s = state;
    if (s.queued) return s.queued as Promise<T>;

    const start = (): Promise<T> => {
      const current = trackWork(run());
      s.running = current;
      const clear = () => {
        if (s.running === current) s.running = null;
        if (!s.running && !s.queued && states.get(key) === s) states.delete(key);
      };
      current.then(clear, clear);
      return current;
    };

    if (!s.running) return start();

    const prior = s.running;
    const queued = prior.then(() => undefined, () => undefined).then(() => {
      if (s.queued === queued) s.queued = null;
      return start();
    });
    s.queued = queued;
    return trackWork(queued);
  };
}
