/**
 * The one walk over many rows.
 *
 * The server is one thread and every SQLite call is synchronous, so a loop
 * whose `await`s are all database calls runs in microtasks alone: no request,
 * timer or Stop gets in until it ends. A loop over rows whose number a person
 * controls goes through here. See "Many rows" in
 * docs/developer/rules/data-and-jobs.md; the gate is
 * `__tests__/unit/architecture/row-loops.test.ts`.
 *
 * @module lib/utils/for-each-row
 */

import { yieldToEventLoop } from '@/lib/utils/sleep'

/** How long a walk may run before the event loop gets a turn. */
const DEFAULT_BUDGET_MS = 10

export interface WalkOptions {
  /** Milliseconds between two turns of the event loop. Default 10. */
  budgetMs?: number
  /** Ends the walk before the next row, which then throws the signal's reason. */
  signal?: AbortSignal
}

type RowSource<R> = Iterable<R> | AsyncIterable<R> | AsyncIterable<readonly R[]>

/**
 * Run `fn` for each row, one after another, giving the event loop a turn
 * whenever about `budgetMs` has passed. Answers how many rows were walked.
 *
 * An async source may give rows or batches of rows: an array from it is a batch.
 * An array from an ordinary iterable is a row, such as an entry of a `Map`.
 *
 * - **Others write at a turn.** What `fn` writes, it reads again first.
 * - The turn falls between `fn` and the asking for the next row, so a source that
 *   ends itself is asked after it. A batch is read whole: its later rows are as
 *   old as the reading of it.
 * - An error from `fn` or from the source ends the walk. A walk that is to go on
 *   catches inside `fn`.
 * - Nothing gets in while one row is worked on, or one batch is read.
 * - Each walk has a clock of its own. A loop around short walks is a walk too, or
 *   none of them ever runs long enough to let others in.
 */
export function forEachRow<R>(
  source: AsyncIterable<readonly R[]>,
  fn: (row: R, index: number) => void | Promise<void>,
  options?: WalkOptions,
): Promise<number>
export function forEachRow<R>(
  source: Iterable<R> | AsyncIterable<R>,
  fn: (row: R, index: number) => void | Promise<void>,
  options?: WalkOptions,
): Promise<number>
export async function forEachRow<R>(
  source: RowSource<R>,
  fn: (row: R, index: number) => void | Promise<void>,
  { budgetMs = DEFAULT_BUDGET_MS, signal }: WalkOptions = {},
): Promise<number> {
  let walked = 0
  let turnedAt = performance.now()

  const breathe = async (): Promise<void> => {
    await yieldToEventLoop()
    turnedAt = performance.now()
  }
  const isDue = (): boolean => performance.now() - turnedAt >= budgetMs

  const walk = async (rows: Iterable<R>): Promise<void> => {
    for (const row of rows) {
      signal?.throwIfAborted()
      // Only a promise is awaited: a walk that scores 100,000 rows in plain code
      // should not pay for a microtask each.
      const pending = fn(row, walked)
      if (pending !== undefined) await pending
      walked++
      if (isDue()) await breathe()
    }
  }

  if (!(Symbol.asyncIterator in source)) {
    await walk(source)
    return walked
  }
  for await (const item of source) {
    await walk(Array.isArray(item) ? (item as readonly R[]) : [item as R])
    // A batch may be empty, and reading it took time all the same.
    if (isDue()) await breathe()
  }
  return walked
}

/** {@link forEachRow} for a walk that makes something of each row. The answers are in the order of the rows. */
export function mapRows<R, O>(
  source: AsyncIterable<readonly R[]>,
  fn: (row: R, index: number) => O | Promise<O>,
  options?: WalkOptions,
): Promise<O[]>
export function mapRows<R, O>(
  source: Iterable<R> | AsyncIterable<R>,
  fn: (row: R, index: number) => O | Promise<O>,
  options?: WalkOptions,
): Promise<O[]>
export async function mapRows<R, O>(
  source: RowSource<R>,
  fn: (row: R, index: number) => O | Promise<O>,
  options?: WalkOptions,
): Promise<O[]> {
  const made: O[] = []
  await forEachRow(source as Iterable<R> | AsyncIterable<R>, async (row, index) => {
    made.push(await fn(row, index))
  }, options)
  return made
}
