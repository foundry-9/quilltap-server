/**
 * The environment a child process starts with.
 *
 * Every process the server starts (a terminal's shell, `zip` / `unzip`, `ps`,
 * the platform's file browser) gets its environment from here: the server's
 * own, less the variables that hold Quilltap's secrets, plus whatever the
 * caller adds. The one exception is the background-job child
 * (`lib/background-jobs/host/processor-host.ts`), which opens the databases
 * and is given the full environment on purpose.
 *
 * A grep-test (`__tests__/unit/lib/process/child-env-chokepoint.test.ts`)
 * holds every `child_process` / `node-pty` caller to this function.
 *
 * @module lib/process/child-env
 */

import { logger } from '@/lib/logger';
import { CHILD_ENV_WITHHELD_KEYS, withoutWithheldEnv } from '@/lib/process/withheld-env';

const childEnvLogger = logger.child({ module: 'process:child-env' });

/**
 * Variables never passed to a child process the server starts. The list lives
 * in `withheld-env.ts`, which the npm CLI's core bundle shares.
 */
export { CHILD_ENV_WITHHELD_KEYS };

/**
 * The server's environment without its secrets, with `extra` laid over it.
 * A withheld key in `extra` is dropped too: no caller may hand one on.
 */
export function childProcessEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...extra };
  const removed = CHILD_ENV_WITHHELD_KEYS.filter((key) => key in merged);
  const env = withoutWithheldEnv(merged);
  if (removed.length > 0) {
    childEnvLogger.debug('Child process environment built without withheld variables', { withheld: removed });
  }
  return env;
}
