/**
 * The "Step N of 3" line of the first-run screens: the recovery key
 * (`/setup`), the profile (`/setup/profile`) and the AI setup
 * (`/setup/providers`, or `/setup/quick` in its place).
 *
 * Only the `/setup/*` route pages pass a step. The Settings wizard
 * (`/settings/wizard`) renders the same `ProviderWizard` without one, so
 * the line never shows outside first run.
 */

// The count and the line live in `lib/ui/first-run/first-run-step.ts`, which
// the Angular app shares (5.0 port).
import { FIRST_RUN_STEP_COUNT, firstRunStepLine, type FirstRunStepNumber } from '@/lib/ui/first-run/first-run-step'

export { FIRST_RUN_STEP_COUNT }
export type { FirstRunStepNumber }

export function FirstRunStep({ step }: { step: FirstRunStepNumber }) {
  return (
    <p className="qt-text-small qt-text-muted">
      {firstRunStepLine(step)}
    </p>
  )
}
