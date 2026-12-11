/**
 * Which process this code is running in: the server, the background-job
 * child, or the browser.
 *
 * The one place that reads the job-child variable (`QUILLTAP_JOB_CHILD`) and
 * tests for the parent IPC channel (`process.send`). Every answer is read at
 * the moment of the call, never cached at module load, because tests set the
 * variable per case. The module imports nothing, so the browser, the job
 * child and the core layer can all load it.
 *
 * Two runtime checks stay literal elsewhere on purpose:
 * `process.env.NEXT_RUNTIME === 'nodejs'` in `instrumentation.ts` (the bundler
 * drops Edge code only behind that literal), and `typeof window` (an SSR
 * guard, not a process role).
 *
 * A grep-test (`__tests__/unit/lib/process/runtime-chokepoint.test.ts`) fails
 * when the variable or `typeof process.send` is read anywhere else.
 *
 * @module lib/process/runtime
 */

/** The process a piece of code is running in. */
export type RuntimeRole = 'server' | 'job-child' | 'browser';

const JOB_CHILD_VARIABLE = 'QUILLTAP_JOB_CHILD';
const JOB_CHILD_VALUE = '1';

/** True in the forked background-job child (`QUILLTAP_JOB_CHILD === '1'`). */
export function isJobChild(): boolean {
  return typeof process !== 'undefined' && process.env?.[JOB_CHILD_VARIABLE] === JOB_CHILD_VALUE;
}

/** True when this process was forked with an IPC channel to its parent (`process.send` exists). */
export function hasParentChannel(): boolean {
  return typeof process !== 'undefined' && typeof process.send === 'function';
}

/** True in the job child when it can also post to the parent: both of the above. */
export function isJobChildWithParent(): boolean {
  return isJobChild() && hasParentChannel();
}

/** The process this code is running in. */
export function runtimeRole(): RuntimeRole {
  if (typeof window !== 'undefined') return 'browser';
  return isJobChild() ? 'job-child' : 'server';
}

/** The variables that mark a forked process as the job child; spread over the fork's environment. */
export function jobChildEnvironment(): Record<string, string> {
  return { [JOB_CHILD_VARIABLE]: JOB_CHILD_VALUE };
}
