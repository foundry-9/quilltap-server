/**
 * A gate that lets a bounded number of calls through at a time.
 *
 * Where `mapLimited` bounds one list, a gate bounds everything handed to it
 * from wherever it is held: two passes that each make their own calls share
 * one cap by sharing one gate.
 *
 * @module lib/utils/call-gate
 */

export interface CallGate {
  /** How many calls may be in flight together (at least 1). */
  readonly limit: number
  /**
   * Run `work` once a lane is free and settle as it settles. First come, first
   * served: with a limit of 1 the calls run strictly in the order they were
   * handed over.
   */
  run<T>(work: () => Promise<T>): Promise<T>
}

/** A gate of `limit` lanes; a limit below 1 (or not a number) is 1. */
export function createCallGate(limit: number): CallGate {
  const lanes = Math.max(1, Math.floor(limit) || 1)
  let active = 0
  const waiting: Array<() => void> = []

  // A finished call hands its lane straight to the next in line, so a caller
  // arriving in between can never push the count past the limit.
  const release = (): void => {
    const next = waiting.shift()
    if (next) next()
    else active--
  }

  return {
    limit: lanes,
    async run<T>(work: () => Promise<T>): Promise<T> {
      if (active >= lanes) {
        await new Promise<void>((resolve) => waiting.push(resolve))
      } else {
        active++
      }
      try {
        return await work()
      } finally {
        release()
      }
    },
  }
}
