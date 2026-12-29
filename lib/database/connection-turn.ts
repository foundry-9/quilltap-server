/**
 * A turn on a database connection.
 *
 * The repositories are async over a synchronous driver, and each database has
 * one connection. A transaction opened by hand around awaited repository calls
 * is therefore open to every other promise chain that runs meanwhile: a write
 * of theirs joins it, and is undone when it rolls back, after they were told
 * it was saved. Work that opens such a transaction holds the connection's turn
 * from BEGIN to COMMIT, and a write that must not be undone with it takes a
 * turn of its own.
 *
 * The rules:
 * - One turn at a time for each database, in the order they were asked for.
 *   The databases do not wait for one another.
 * - A turn delays; it never drops or refuses a second request.
 * - A nested turn on the same database runs at once, as part of the one its
 *   caller holds. The caller must wait for it.
 * - Turns on several databases nest in one order: main, mount index, LLM logs.
 *   Asking for an earlier one while holding a later one throws, since two
 *   chains doing it both ways round would wait for each other for ever.
 * - The mark that says who holds a turn follows everything the holder starts,
 *   timers and work it does not wait for included. It counts only until the
 *   turn ends; from then on that work waits like any other.
 *   {@link outsideConnectionTurn} starts work that must not count as the
 *   holder's even before that.
 * - A turn is for database work. File, network and model calls stay outside.
 *
 * The one door for this in the server process; no second queue beside it.
 *
 * @module database/connection-turn
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate as setImmediateTimer } from 'node:timers';

import type { RepositoryDbTarget } from '@/lib/database/repositories/base.repository';
import { logger } from '@/lib/logger';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { processSingleton } from '@/lib/utils/process-singleton';

const log = logger.child({ module: 'database:connection-turn' });

/** Holding a turn for this long is logged as a warning. */
export const LONG_TURN_MS = 10_000;

/** The order in which turns on several databases may nest. */
const NESTING_ORDER: Record<RepositoryDbTarget, number> = { main: 0, mountIndex: 1, llmLogs: 2 };

interface HeldTurn {
  readonly target: RepositoryDbTarget;
  readonly who: string;
  /** The turn this one was taken inside of, on another database. */
  readonly outer: HeldTurn | undefined;
  live: boolean;
}

const runInTurn = createKeyedLock('database.connection-turn');
const heldTurns = processSingleton(
  'database.connectionTurn.held',
  () => new AsyncLocalStorage<HeldTurn | undefined>(),
);
/** Who has the turn on each database now; for the log only. */
const holders = processSingleton(
  'database.connectionTurn.holders',
  () => new Map<RepositoryDbTarget, string>(),
);

interface OpenTransaction {
  readonly target: RepositoryDbTarget;
  readonly who: string;
  /** What has been reported already, so that a loop of writes is one line. */
  readonly reported: Set<string>;
}

/** The transaction held open around awaited calls on each connection. */
const openTransactions = processSingleton(
  'database.connectionTurn.openTransactions',
  () => new WeakMap<object, OpenTransaction>(),
);

/** The turns the calling chain holds, innermost first. */
function turnsHeldHere(): HeldTurn[] {
  const held: HeldTurn[] = [];
  for (let turn = heldTurns.getStore(); turn; turn = turn.outer) {
    if (turn.live) held.push(turn);
  }
  return held;
}

/**
 * Run `work` while nobody else has a turn on `target`'s connection, and answer
 * what it answers. `who` names the work in the log. A failure is the caller's
 * own and never reaches the next in line.
 */
export async function withConnectionTurn<R>(
  target: RepositoryDbTarget,
  who: string,
  work: () => Promise<R>,
): Promise<R> {
  const held = turnsHeldHere();
  if (held.some(turn => turn.target === target)) return work();

  const later = held.find(turn => NESTING_ORDER[turn.target] > NESTING_ORDER[target]);
  if (later) {
    throw new Error(
      `"${who}" asked for a turn on the ${target} connection while "${later.who}" holds the ${later.target} one: ` +
      'turns nest in the order main, mountIndex, llmLogs',
    );
  }

  const askedAt = Date.now();
  const ahead = holders.get(target);
  if (ahead) log.debug('Waiting for a turn on the connection', { target, who, heldBy: ahead });

  return runInTurn(target, async () => {
    const startedAt = Date.now();
    if (ahead) log.debug('Got the turn on the connection', { target, who, waitedMs: startedAt - askedAt });

    const turn: HeldTurn = { target, who, outer: heldTurns.getStore(), live: true };
    holders.set(target, who);
    let warned = false;
    const warnLong = (): void => {
      warned = true;
      log.warn('A turn on the connection is being held for a long time', {
        target, who, heldMs: Date.now() - startedAt,
      });
    };
    const longTimer = setTimeout(warnLong, LONG_TURN_MS);
    longTimer.unref?.();
    try {
      return await heldTurns.run(turn, work);
    } finally {
      turn.live = false;
      holders.delete(target);
      clearTimeout(longTimer);
      // Work that never let the event loop go also kept the timer from firing.
      if (!warned && Date.now() - startedAt >= LONG_TURN_MS) warnLong();
    }
  });
}

/**
 * Run `fn` as if the calling chain held no turn: a turn asked for inside it
 * waits, even while the caller's own is still held. For work that is started
 * and not waited for. Waiting for it from inside a turn it needs never ends.
 */
export function outsideConnectionTurn<R>(fn: () => R): R {
  return heldTurns.run(undefined, fn);
}

/**
 * For `withAsyncTransaction` alone, which holds `target`'s turn: say that a
 * transaction is open on `db`, until the answer is called.
 */
export function noteOpenTransaction(db: object, target: RepositoryDbTarget, who: string): () => void {
  openTransactions.set(db, { target, who, reported: new Set() });
  return () => { openTransactions.delete(db); };
}

/**
 * Called by whatever writes on a connection: log an error when somebody else's
 * transaction is open on it, because the write is then undone if that one rolls
 * back. `what` names the write; each is reported once for a transaction. The
 * write goes on. It cannot be made to wait here, because the holder may be
 * waiting for a lock the writer owns.
 */
export function reportForeignWrite(db: object, what: string): void {
  const open = openTransactions.get(db);
  if (!open || open.reported.has(what)) return;
  if (turnsHeldHere().some(turn => turn.target === open.target)) return;
  open.reported.add(what);
  log.error('A write landed in the open transaction of other work and is undone if that fails', {
    target: open.target, heldBy: open.who, write: what,
  });
}

/**
 * Resolve in an event-loop turn of its own. Work with real I/O must not hold a
 * connection's turn; started here, it cannot begin between two awaits of a
 * transaction whose body never lets the event loop go.
 */
export function nextEventLoopTurn(): Promise<void> {
  return new Promise(resolve => {
    setImmediateTimer(() => resolve());
  });
}
