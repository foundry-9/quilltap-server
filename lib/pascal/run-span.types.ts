/**
 * The span of what a held roll could have come to. Its own module, with no
 * server import, because the browser reads it (both UIs' hold dialog).
 */

/**
 * What a draw could have produced, given the run's resolved parameters: the
 * low and high ends, each inclusive unless flagged. The range form's raw draw
 * is half-open (`[min, max)`); after rounding both ends are reachable values.
 * The hold dialog shows these so the operator knows what they are bending.
 */
export interface RunSpan {
  min: number;
  max: number;
  minExclusive?: boolean;
  maxExclusive?: boolean;
}
