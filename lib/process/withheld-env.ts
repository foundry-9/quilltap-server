/**
 * The variables a child process never inherits, and the environment without
 * them.
 *
 * Pure (no logger), so the CLI's core bundle (`lib/cli-core/`) carries it as it
 * is: the server's `childProcessEnv` (`lib/process/child-env.ts`) and the npm
 * CLI's child processes drop the same keys from one list.
 *
 * @module lib/process/withheld-env
 */

/** Variables never passed to a child process: the database pepper and the database passphrase. */
export const CHILD_ENV_WITHHELD_KEYS: readonly string[] = ['ENCRYPTION_MASTER_PEPPER', 'QUILLTAP_DB_PASSPHRASE'];

/** A copy of `env` without the withheld variables; `env` itself is unchanged. */
export function withoutWithheldEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };
  for (const key of CHILD_ENV_WITHHELD_KEYS) delete copy[key];
  return copy;
}
