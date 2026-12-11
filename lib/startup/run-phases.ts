/**
 * The server's start-up: `SERVER_STARTUP_PHASES` through the phase runner.
 *
 * `register()` in `instrumentation.ts` loads this module (behind its
 * `NEXT_RUNTIME === 'nodejs'` guard) and awaits `runServerStartup()`, at boot
 * and again after an unlock. A `'propagate'` phase's throw rejects it, as a
 * throw outside the old main `try` rejected `register()`; a halt, a failed
 * start-up and a finished one all resolve, leaving the server up.
 *
 * The generic runner lives in `./phases/runner.ts`, which the job child
 * imports without this module, so its bundle never takes in the server's
 * table. See docs/developer/rules/platform.md, "Start-up phases".
 *
 * @module startup/run-phases
 */

import { SERVER_STARTUP_PHASES } from './phases/server';
import { createStartupContext, runStartupPhases } from './phases/runner';

export { runStartupPhases } from './phases/runner';

export async function runServerStartup(): Promise<void> {
  const ctx = createStartupContext({ errorLogContext: 'instrumentation.register' });
  await runStartupPhases(SERVER_STARTUP_PHASES, 'server', ctx);
}
