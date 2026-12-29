/**
 * The one way to hold a transaction open around awaited repository calls.
 *
 * New work does not use it: a transaction is a `unitOfWork` (`./unit-of-work`),
 * whose body is synchronous. Two callers are left whose bodies are async, the
 * job applier and the overwriting chat import (`withTransaction`, `./manager`),
 * and both go once their bodies are synchronous.
 *
 * Between two of the awaits any other promise chain can run on the same
 * connection. What is done about it:
 * - The connection's turn is held from BEGIN to COMMIT, so another transaction
 *   of this kind, a job's claim and everything else that takes a turn waits.
 * - A write that takes none and lands inside is logged as an error
 *   (`reportForeignWrite`). It is not made to wait: the holder may be waiting
 *   for a keyed lock which that writer owns.
 * - A body that waits for anything but the database is logged as an error, in
 *   production too. Files, the network and a module's first `import()` belong
 *   before the call or after it.
 *
 * @module lib/database/async-transaction
 */

import { clearImmediate, clearTimeout, setImmediate, setTimeout } from 'node:timers';

import type { Database as DatabaseType } from 'better-sqlite3';

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

import { noteOpenTransaction, withConnectionTurn } from './connection-turn';
import type { RepositoryDbTarget } from './repositories/base.repository';
import { connectionOf, holdAfterCommit } from './unit-of-work';

const log = logger.child({ module: 'database:async-transaction' });

/**
 * Whether the event loop has turned since this was called. Microtasks, which is
 * all that repository calls over a synchronous driver need, do not turn it.
 */
function watchEventLoop(): { hasTurned(): boolean; stop(): void } {
  let turned = false;
  const mark = (): void => { turned = true; };
  // Both, because either may be the first to come round, depending on where in
  // the loop the transaction began.
  const immediate = setImmediate(mark);
  const timer = setTimeout(mark, 0);
  return {
    hasTurned: () => turned,
    stop: () => {
      clearImmediate(immediate);
      clearTimeout(timer);
    },
  };
}

function rollBack(db: DatabaseType, context: Record<string, unknown>): void {
  try {
    db.exec('ROLLBACK');
  } catch (error) {
    // The error that ended the work is the one to tell, so this is only logged.
    if (db.inTransaction) {
      log.error('A transaction could not be rolled back and is still open', { ...context, error: getErrorMessage(error) });
    } else {
      log.debug('SQLite had already rolled the transaction back', context);
    }
  }
}

/**
 * Run `work` in one transaction on `target`, and answer what it answers. Any
 * failure rolls all of it back and is thrown. `who` names the work in the log
 * and in errors; `details` goes with it into the log.
 *
 * Units of work inside it are savepoints, and what they want done after a
 * commit waits for this one. On several databases these nest in the order main,
 * mount index, LLM logs, each with a commit of its own. One inside another on
 * the same database is refused.
 */
export function withAsyncTransaction<R>(
  target: RepositoryDbTarget,
  who: string,
  work: () => Promise<R>,
  details: Record<string, unknown> = {},
): Promise<R> {
  return withConnectionTurn(target, who, async () => {
    const context = { ...details, target, who };
    const db = connectionOf(target, who);
    if (db.inTransaction) {
      throw new Error(`"${who}" cannot begin a transaction on the ${target} database: one is open already`);
    }

    const startedAt = Date.now();
    db.exec('BEGIN IMMEDIATE');
    const afterCommit = holdAfterCommit(target, who);
    const noLongerOpen = noteOpenTransaction(db, target, who);
    const eventLoop = watchEventLoop();
    let committed = false;
    try {
      const result = await work();
      db.exec('COMMIT');
      committed = true;
      return result;
    } catch (error) {
      rollBack(db, context);
      throw error;
    } finally {
      const durationMs = Date.now() - startedAt;
      if (eventLoop.hasTurned()) {
        log.error('A transaction waited for something other than the database while it was open', {
          ...context, durationMs, committed,
        });
      }
      eventLoop.stop();
      noLongerOpen();
      log.debug('Async transaction', { ...context, durationMs, committed });
      if (committed) afterCommit.release();
      else afterCommit.drop();
    }
  });
}
