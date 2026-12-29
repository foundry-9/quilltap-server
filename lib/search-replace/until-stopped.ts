/**
 * The rows of a replace that a person can stop (#441), for `forEachRow`.
 *
 * `stopRequested` is asked before each row, after any turn the walk gave the
 * event loop, which is where a Stop request gets in. The first turn is taken
 * here: the list may have been long in the reading, and a Stop asked for
 * meanwhile must be heard before the first row is changed.
 *
 * @module search-replace/until-stopped
 */

import { yieldToEventLoop } from '@/lib/utils/sleep';

export async function* untilStopped<R>(rows: Iterable<R>, stopRequested: () => boolean): AsyncGenerator<R, void, undefined> {
  await yieldToEventLoop();
  for (const row of rows) {
    if (stopRequested()) return;
    yield row;
  }
}
