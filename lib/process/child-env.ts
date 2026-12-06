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

const childEnvLogger = logger.child({ module: 'process:child-env' });

/** Variables never passed to a child process the server starts. */
export const CHILD_ENV_WITHHELD_KEYS: readonly string[] = ['ENCRYPTION_MASTER_PEPPER', 'QUILLTAP_DB_PASSPHRASE'];

/**
 * The server's environment without its secrets, with `extra` laid over it.
 * A withheld key in `extra` is dropped too: no caller may hand one on.
 */
export function childProcessEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  const removed: string[] = [];
  for (const key of CHILD_ENV_WITHHELD_KEYS) {
    if (key in env) {
      delete env[key];
      removed.push(key);
    }
  }
  if (removed.length > 0) {
    childEnvLogger.debug('Child process environment built without withheld variables', { withheld: removed });
  }
  return env;
}
