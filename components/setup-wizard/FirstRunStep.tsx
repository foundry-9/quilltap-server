/**
 * The "Step N of 3" line of the first-run screens: the recovery key
 * (`/setup`), the profile (`/setup/profile`) and the AI setup
 * (`/setup/providers`, or `/setup/quick` in its place).
 *
 * Only the `/setup/*` route pages pass a step. The Settings wizard
 * (`/settings/wizard`) renders the same `ProviderWizard` without one, so
 * the line never shows outside first run.
 */

/** How many steps first run counts: the key, the profile, the AI setup. */
export const FIRST_RUN_STEP_COUNT = 3

export type FirstRunStepNumber = 1 | 2 | 3

export function FirstRunStep({ step }: { step: FirstRunStepNumber }) {
  return (
    <p className="qt-text-small qt-text-muted">
      {`Step ${step} of ${FIRST_RUN_STEP_COUNT}`}
    </p>
  )
}
