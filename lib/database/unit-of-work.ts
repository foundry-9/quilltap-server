/**
 * The one way to open a transaction on any of the three databases.
 *
 * A unit of work is synchronous, so nothing else in the process can run while
 * it is open: no other chain's write can join it, and nothing it read can
 * change before it writes. It lands whole or not at all, and it always throws
 * when it fails.
 *
 * - **No I/O inside.** An `await` does not compile. A synchronous disk call
 *   would, so it is a rule: read files before a unit opens, and write them
 *   after it has committed.
 * - **It nests.** Inside another on the same database it is a savepoint: a
 *   failure that the outer body catches undoes only the inner part. Units on
 *   two databases are separate, each with its own commit: when the outer one
 *   fails after the inner one has committed, the inner one stands. Only work
 *   that can be repeated may be written that way.
 * - **It refuses where a write cannot be right**: in the job child, whose
 *   connections are read-only, and in a dry scope, except for the LLM logs.
 *
 * @module lib/database/unit-of-work
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { isJobChild } from '@/lib/process/runtime';
import { isInDryScope } from '@/lib/repositories/dry-scope';
import { processSingleton } from '@/lib/utils/process-singleton';

import { requireLLMLogsDb } from './backends/sqlite/llm-logs-guard';
import { requireMountIndexDb } from './backends/sqlite/mount-index-guard';
import { reportForeignWrite } from './connection-turn';
import { QueryTranslationError } from './query-translation-error';
import type { RepositoryDbTarget } from './repositories/base.repository';
import { requireMainDb } from './repositories/main-db';
import { openTable, type RowOf, type Table } from './table';
import type { TableDefinition } from './tables';

const log = logger.child({ module: 'database:unit-of-work' });

/** Holding the server's one thread for longer than this is logged as a warning. */
export const LONG_UNIT_MS = 250;

/** Refuses a body that is, or may be, a promise. */
type NotAPromise<R> = [Extract<R, PromiseLike<unknown>>] extends [never] ? unknown : never;

/** What the body of a unit of work writes through. It stops working when the body returns. */
export interface UnitOfWork<DB extends RepositoryDbTarget = RepositoryDbTarget> {
  readonly target: DB;
  /** The raw connection, for SQL the table layer does not write. Do not keep it. */
  readonly db: DatabaseType;
  /** The typed table; a table of another database does not compile. */
  table<D extends TableDefinition<z.ZodObject, DB>>(definition: D): Table<RowOf<D>>;
  /**
   * Run `fn` once the outermost transaction has committed, in the order asked
   * for and before the outermost call returns; dropped if this unit rolls back.
   * For a hint or a cache drop. One that throws is logged and the rest still
   * run: the data is saved.
   */
  afterCommit(fn: () => void): void;
}

/** Thrown by a handle whose unit of work is over. */
export class UnitOfWorkClosedError extends Error {
  constructor(who: string, why = 'it has ended, and its handle was used after that') {
    super(`The unit of work "${who}" cannot be used: ${why}`);
    this.name = 'UnitOfWorkClosedError';
  }
}

/** Thrown before anything begins, in a process or a scope that must not write. */
export class UnitOfWorkRefusedError extends Error {
  constructor(who: string, where: string) {
    super(`The unit of work "${who}" was refused: ${where}`);
    this.name = 'UnitOfWorkRefusedError';
  }
}

/** One open call of {@link unitOfWork}. */
interface Level {
  readonly who: string;
  open: boolean;
}

interface Callback {
  readonly who: string;
  /** The level that drops it by rolling back; its outer one's, once it has ended well. */
  level: Level;
  readonly run: () => void;
}

/** What is open on one connection. */
interface ConnectionState {
  /** Outermost first. */
  readonly levels: Level[];
  callbacks: Callback[];
  /** Where callbacks wait while a transaction that is no unit of work is open around one. */
  held: Callback[] | null;
}

// By connection, so that one that is closed and opened again starts clean.
const states = processSingleton('database.unitOfWork', () => new WeakMap<DatabaseType, ConnectionState>());

function stateOf(db: DatabaseType): ConnectionState {
  let state = states.get(db);
  if (!state) {
    state = { levels: [], callbacks: [], held: null };
    states.set(db, state);
  }
  return state;
}

/** The open connection of a database; throws when there is none to write on. */
export function connectionOf(target: RepositoryDbTarget, who: string): DatabaseType {
  switch (target) {
    case 'main': return requireMainDb(who);
    case 'mountIndex': return requireMountIndexDb();
    case 'llmLogs': return requireLLMLogsDb();
  }
}

function refuseWhereNothingMayBeWritten(target: RepositoryDbTarget, who: string): void {
  const where = isJobChild() ? 'the job child does not write; its writes go to the server'
    : target !== 'llmLogs' && isInDryScope() ? 'a dry run writes nothing'
      : null;
  if (where === null) return;
  log.debug('Unit of work refused', { target, who, where });
  throw new UnitOfWorkRefusedError(who, where);
}

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null | undefined)?.then === 'function';

/** Log the failure of a promise that nobody waits for, which would otherwise end the process. */
function logFailureOf(promise: PromiseLike<unknown>, message: string, who: string): void {
  void Promise.resolve(promise).catch((error: unknown) => log.error(message, { who, error: getErrorMessage(error) }));
}

function runCallbacks(callbacks: readonly Callback[]): void {
  for (const { who, run } of callbacks) {
    try {
      const result: unknown = run();
      if (isThenable(result)) logFailureOf(result, 'Work after a commit failed; the data is saved', who);
    } catch (error) {
      log.error('Work after a commit failed; the data is saved', { who, error: getErrorMessage(error) });
    }
  }
}

/** The outermost unit has ended well: run what waited for it, or leave it to the transaction around it. */
function settleCallbacks(db: DatabaseType, state: ConnectionState, target: RepositoryDbTarget, who: string): void {
  const callbacks = state.callbacks;
  state.callbacks = [];
  if (callbacks.length === 0) return;
  if (db.inTransaction) {
    if (state.held) {
      state.held.push(...callbacks);
      return;
    }
    // Nobody will say when that transaction ends, so this is the last chance to run them.
    log.warn('Work after a commit runs before it: the transaction around this unit of work does not hold it', {
      target, who, callbacks: callbacks.length,
    });
  }
  runCallbacks(callbacks);
}

/**
 * Run `work` in one transaction on `target`, and answer what it answers. `who`
 * names the work in the log and in errors. Any failure rolls all of it back and
 * is thrown, whatever fallback scope the caller is in.
 */
export function unitOfWork<DB extends RepositoryDbTarget, R>(
  target: DB,
  who: string,
  work: (tx: UnitOfWork<DB>) => R & NotAPromise<R>,
): R {
  refuseWhereNothingMayBeWritten(target, who);
  return runOn(connectionOf(target, who), target, who, work);
}

/**
 * {@link unitOfWork} on a connection the caller was handed, for the collection,
 * which is made on one. Everything else names its database.
 */
export function unitOfWorkOn<DB extends RepositoryDbTarget, R>(
  db: DatabaseType,
  target: DB,
  who: string,
  work: (tx: UnitOfWork<DB>) => R & NotAPromise<R>,
): R {
  refuseWhereNothingMayBeWritten(target, who);
  return runOn(db, target, who, work);
}

function runOn<DB extends RepositoryDbTarget, R>(
  db: DatabaseType,
  target: DB,
  who: string,
  work: (tx: UnitOfWork<DB>) => R & NotAPromise<R>,
): R {
  const state = stateOf(db);
  const outer = state.levels.at(-1);
  if (outer && !db.inTransaction) throw lostTransaction(outer.who);
  if (!outer) reportForeignWrite(db, who);

  const level: Level = { who, open: true };
  const depth = state.levels.length + 1;
  const live = (): DatabaseType => {
    if (!level.open) throw new UnitOfWorkClosedError(who);
    if (!db.inTransaction) throw lostTransaction(who);
    return db;
  };
  const tx: UnitOfWork<DB> = {
    target,
    get db() { return live(); },
    table: (definition) => {
      live();
      if (definition.database !== target) {
        throw new QueryTranslationError(`"${definition.name}" is not a table of the ${target} database ("${who}")`);
      }
      return openTable(definition, live);
    },
    afterCommit: (run) => {
      live();
      state.callbacks.push({ who, level, run });
    },
  };

  const startedAt = Date.now();
  let outcome: 'committed' | 'rolled back' = 'rolled back';
  try {
    const result = db.transaction((): R => {
      state.levels.push(level);
      try {
        const answer: R = work(tx);
        if (isThenable(answer)) {
          // Its code has started, and goes on after the rollback.
          logFailureOf(answer, 'The asynchronous body of a refused unit of work failed', who);
          throw new TypeError(`The unit of work "${who}" has an asynchronous body; nothing was written`);
        }
        return answer;
      } finally {
        level.open = false;
        state.levels.pop();
      }
    }).immediate();
    outcome = 'committed';
    if (outer) {
      for (const callback of state.callbacks) if (callback.level === level) callback.level = outer;
    }
    return result;
  } catch (error) {
    state.callbacks = state.callbacks.filter((callback) => callback.level !== level);
    throw error;
  } finally {
    const durationMs = Date.now() - startedAt;
    log.debug('Unit of work', { target, who, depth, durationMs, outcome });
    if (depth === 1 && durationMs > LONG_UNIT_MS) {
      log.warn('A unit of work held the thread for a long time', { target, who, durationMs });
    }
    if (depth === 1 && outcome === 'committed') settleCallbacks(db, state, target, who);
  }
}

/**
 * SQLite ends the whole transaction by itself on some failures (a full disk, an
 * I/O error). A write after that would be saved on its own.
 */
function lostTransaction(who: string): UnitOfWorkClosedError {
  return new UnitOfWorkClosedError(who, 'SQLite has rolled its transaction back');
}

/**
 * For `withAsyncTransaction`, which opens one around awaited calls: hold what
 * the units of work inside it want done after a commit. Call it once the
 * transaction has begun, then `release` after its COMMIT, or `drop` after a
 * rollback.
 */
export function holdAfterCommit(target: RepositoryDbTarget, who: string): { release(): void; drop(): void } {
  const state = stateOf(connectionOf(target, who));
  if (state.held) throw new Error(`"${who}" cannot hold the work after a commit on ${target}: it is held already`);
  const held: Callback[] = [];
  state.held = held;
  const end = (): void => {
    if (state.held === held) state.held = null;
  };
  return {
    release: () => {
      end();
      runCallbacks(held.splice(0));
    },
    drop: () => {
      end();
      log.debug('Work after a commit dropped with its transaction', { target, who, callbacks: held.length });
      held.length = 0;
    },
  };
}

/**
 * Runs one synchronous step in a transaction on the connection a walker was
 * handed. For a walker that a migration shares with the server: the server
 * passes {@link stepsInUnitsOn}, and a migration, whose connection is its own,
 * passes a transaction on that.
 */
export type RunAtomically = (step: () => void) => void;

/** Each step in a unit of work of its own on `target`. */
export function stepsInUnitsOn(target: RepositoryDbTarget, who: string): RunAtomically {
  return (step) => unitOfWork(target, who, () => { step(); });
}
