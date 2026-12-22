/**
 * The "Step N of M" line for a wizard whose steps run in a fixed order: the
 * step's place in `order`, counted from one (an unlisted step counts as the
 * first), out of the length of `order`. One copy for both UIs (5.0 port,
 * phase A4).
 *
 * @module lib/ui/wizard-step
 */
export function wizardStep<TStep extends string>(
  order: ReadonlyArray<TStep>,
  step: TStep,
): { current: number; total: number } {
  return { current: Math.max(order.indexOf(step), 0) + 1, total: order.length }
}
