/**
 * The count behind the "Step N of 3" line of the first-run screens: the
 * recovery key (`/setup`), the profile (`/setup/profile`) and the AI setup
 * (`/setup/providers`, or `/setup/quick` in its place). Shared by React's
 * `FirstRunStep` and the Angular app's (5.0 port).
 *
 * @module lib/ui/first-run/first-run-step
 */

/** How many steps first run counts: the key, the profile, the AI setup. */
export const FIRST_RUN_STEP_COUNT = 3

export type FirstRunStepNumber = 1 | 2 | 3

/** The line itself. */
export function firstRunStepLine(step: FirstRunStepNumber): string {
  return `Step ${step} of ${FIRST_RUN_STEP_COUNT}`
}
