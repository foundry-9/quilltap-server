/**
 * The span arithmetic of a range roll: what the raw draw can be, and what it
 * can come to after the transform. One copy, read by the runner
 * (`custom-tools.ts`) and by the Workbench's "Values land in" sentence
 * (`lib/ui/custom-tools/builder.ts`), so the two cannot disagree (#867).
 *
 * Client-safe: arithmetic and a type, with no server import.
 *
 * @module lib/pascal/roll-span
 */

import type { RunSpan } from './run-span.types';

/** What a range roll's raw draw can be: `[min, max)`, or the one value when the ends meet. */
export function rangeRollSpan(min: number, max: number): RunSpan {
  return min === max ? { min, max } : { min, max, maxExclusive: true };
}

/**
 * Carry a raw span through the range form's transform (multiply, offset,
 * round). A negative multiplier swaps the ends, and with them which end is
 * open. Rounding makes both ends reachable values: the largest rounding of a
 * value strictly below `t` is `ceil(t - 0.5)`, the smallest of one strictly
 * above is `Math.round(t)` (which rounds halves up).
 */
export function transformSpan(span: RunSpan, multiplier: number, offset: number, round: boolean): RunSpan {
  const low = span.min * multiplier + offset;
  const high = span.max * multiplier + offset;
  const swapped = multiplier < 0;
  const out: RunSpan =
    multiplier === 0
      ? { min: offset, max: offset }
      : swapped
        ? { min: high, max: low, ...(span.maxExclusive ? { minExclusive: true } : {}) }
        : { min: low, max: high, ...(span.maxExclusive ? { maxExclusive: true } : {}) };
  if (!round) return out;
  return {
    min: Math.round(out.min),
    max: out.maxExclusive ? Math.ceil(out.max - 0.5) : Math.round(out.max),
  };
}
