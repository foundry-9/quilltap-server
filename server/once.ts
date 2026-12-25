/**
 * Once-per-process claims for the server's composition root.
 *
 * `server/main.ts` (and `server/dev.mts`) create what a process must have one
 * of: the listener, the WebSocket server, the lifecycle handlers, start-up.
 * In development Vite's module runner could in principle evaluate a file a
 * second time (it would, with HMR on; `vite.config.mts` turns it off), so each
 * entry claims its name when it is evaluated and a second claim throws, which
 * stops a second listener from ever opening. The claims live on `globalThis`
 * through `processSingleton`, so a second copy of this module sees the first
 * one's.
 *
 * docs/developer/features/v5-0-server.md §5.7.
 */

import { processSingleton } from '@/lib/utils/process-singleton';

const claimed = processSingleton('server.once-per-process', () => new Set<string>());

/** Thrown when a once-per-process file is evaluated a second time. */
export class EvaluatedTwiceError extends Error {
  constructor(name: string) {
    super(
      `${name} was evaluated a second time in this process. It creates what a process has one of ` +
        '(the listener, the lifecycle handlers, start-up) and must be evaluated once: restart the process.',
    );
    this.name = 'EvaluatedTwiceError';
  }
}

/** Claim `name` for this process; throws {@link EvaluatedTwiceError} when it was claimed already. */
export function claimOncePerProcess(name: string): void {
  if (claimed.has(name)) throw new EvaluatedTwiceError(name);
  claimed.add(name);
}
