/**
 * The files whose change restarts the development process
 * (docs/developer/features/v5-0-server.md §5.7, the contract's point 4).
 * `server/dev-supervisor.ts` watches exactly these and nothing else.
 *
 * Two kinds:
 *
 * - **How the dev server is made:** `server/dev.mts`, `vite.config.mts` and
 *   `server/externals.json` (which the config reads).
 * - **What `server/main.ts` holds for the life of the process:** `main.ts`
 *   and the `server/` files it imports statically. They are evaluated once
 *   (`server/once.ts`) and never again, so a change to one could only reach
 *   the process through a restart. `__tests__/unit/server/dev-restart.test.ts`
 *   fails when `main.ts` statically imports a `server/` file that is not
 *   listed.
 *
 * A change to anything else under `server/` or `lib/` is served by the next
 * request without a restart. The `lib/` modules `main.ts` holds (start-up,
 * the lifecycle, the bind address) are the exception that is not listed:
 * listing them would restart on most saves; a change to start-up code takes
 * effect at the next start.
 *
 * Paths are relative to the repository root.
 */

export const DEV_RESTART_FILES: readonly string[] = [
  'server/dev.mts',
  'vite.config.mts',
  'server/externals.json',
  'server/main.ts',
  'server/load-env.ts',
  'server/once.ts',
  'server/start.ts',
  'server/http/next-standalone.ts',
];

/** What `server/dev-supervisor.ts` does when the server process exits. */
export type ServerExitDecision = 'exit' | 'start-again' | 'wait-for-change';

/** The supervisor's state at the moment the server process exits. */
export interface ServerExitState {
  /** The supervisor was asked to stop (SIGINT, SIGTERM or SIGHUP). */
  stopping: boolean;
  /** The supervisor stopped the server itself because a listed file changed. */
  restarting: boolean;
  /** The server's exit code (a signal counts as 1). */
  exitCode: number;
  /** When the supervisor last restarted the server, in ms; 0 if it never has. */
  restartedAt: number;
  /** When this server process was started, in ms. */
  startedAt: number;
  /** Now, in ms. */
  now: number;
}

/** A server that dies this soon after a restart is waiting for a fix, not finished. */
export const FAILED_RESTART_WINDOW_MS = 10_000;

/**
 * The supervisor's one decision on a server exit. A stop wins over everything:
 * a Ctrl-C or SIGTERM that arrives while the old server is draining for a
 * restart must end `npm run dev`, never start a new server that would hold the
 * port and the instance lock after whoever sent the signal has moved on.
 */
export function decideOnServerExit(state: ServerExitState): ServerExitDecision {
  if (state.stopping) return 'exit';
  if (state.restarting) return 'start-again';
  if (state.exitCode !== 0 && state.restartedAt > 0 && state.now - state.startedAt < FAILED_RESTART_WINDOW_MS) {
    return 'wait-for-change';
  }
  return 'exit';
}
