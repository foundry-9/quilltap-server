/**
 * The server's start-up: `SERVER_STARTUP_PHASES` through the phase runner.
 *
 * `server/main.ts` awaits `runServerStartup()` after the pages are
 * prepared and before the listener opens (`server/start.ts`); the unlock route runs it
 * again after a start that stopped at the passphrase. A `'propagate'` phase's
 * throw rejects it, and `server/main.ts` then tears down and exits; a halt, a
 * failed start-up and a finished one all resolve, leaving the server up.
 *
 * The generic runner lives in `./phases/runner.ts`, which the job child
 * imports without this module, so its bundle never takes in the server's
 * table. See docs/developer/rules/platform.md, "Start-up phases".
 *
 * @module startup/run-phases
 */

import { SERVER_STARTUP_LOG_CONTEXT, SERVER_STARTUP_PHASES } from './phases/server';
import { createStartupContext, runStartupPhases, type StartupRunOutcome } from './phases/runner';

export { runStartupPhases } from './phases/runner';

/** Run the server's start-up; resolves with how the run ended. */
export async function runServerStartup(): Promise<StartupRunOutcome> {
  const ctx = createStartupContext({ errorLogContext: SERVER_STARTUP_LOG_CONTEXT });
  return runStartupPhases(SERVER_STARTUP_PHASES, 'server', ctx);
}
