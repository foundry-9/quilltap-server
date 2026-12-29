/**
 * A clock for tests of `forEachRow` (`lib/utils/for-each-row.ts`), which gives
 * the event loop a turn by time: a test's few rows take no time at all, so
 * without this the walk never owes one.
 */

/**
 * From here on each look at `performance.now()` finds `ms` more gone by, so a
 * walk gives a turn after every row. Undo it with `mockRestore()` on the answer,
 * or with `jest.restoreAllMocks()`.
 */
export function everyRowTakes(ms = 20): jest.SpyInstance<number, []> {
  let now = performance.now()
  return jest.spyOn(performance, 'now').mockImplementation(() => (now += ms))
}

/**
 * A clock that stands still until the test lets time pass, for one of several
 * walks that run in one call. {@link everyRowTakes} makes each of them give
 * turns, so work served at a turn of the one says nothing about the other: put
 * `pass()` where only the walk in question has it in its rows. An inner walk's
 * time counts for the walk around it as well, so for the inner one look at how
 * far it had come when the waiting work ran.
 */
export function clockByHand(): { pass: (ms?: number) => void; mockRestore: () => void } {
  let now = performance.now()
  const clock = jest.spyOn(performance, 'now').mockImplementation(() => now)
  return { pass: (ms = 20) => { now += ms }, mockRestore: () => clock.mockRestore() }
}

/** {@link everyRowTakes} for every test of the `describe` (or file) this is called in. */
export function slowRowsInEachTest(): void {
  let clock: ReturnType<typeof everyRowTakes>
  beforeEach(() => { clock = everyRowTakes() })
  afterEach(() => { clock.mockRestore() })
}
