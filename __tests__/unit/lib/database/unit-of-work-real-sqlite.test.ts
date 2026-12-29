/**
 * The unit of work (refactor 5.1, S3.P10) on real SQLite: three databases, each
 * with a table of its own shape in the shipped schema. A failure partway is
 * made by a trigger, so the rollback is SQLite's.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = () => logger;
  return { logger };
});

const mockOpen: { main: DatabaseType | null; mountIndex: DatabaseType | null; llmLogs: DatabaseType | null } =
  { main: null, mountIndex: null, llmLogs: null };
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: () => mockOpen.main }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: () => mockOpen.mountIndex,
  isMountIndexDegraded: () => false,
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: () => mockOpen.llmLogs,
  isLLMLogsDegraded: () => false,
}));

import { QueryTranslationError } from '@/lib/database/query-translation-error';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { Table } from '@/lib/database/table';
import { textReplacementRules } from '@/lib/database/tables/settings';
import { groupDocMountLinks } from '@/lib/database/tables/mount-index';
import { logEntries } from '@/lib/database/tables/llm-logs';
import {
  holdAfterCommit,
  LONG_UNIT_MS,
  stepsInUnitsOn,
  unitOfWork,
  UnitOfWorkClosedError,
  UnitOfWorkRefusedError,
  type UnitOfWork,
} from '@/lib/database/unit-of-work';
import { logger } from '@/lib/logger';
import { runDry } from '@/lib/repositories/dry-scope';
import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import snapshotJson from '@/migrations/bootstrap/current-schema.generated.json';
import { applySchema, type InstanceDatabase, type SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (file: string) => DatabaseType;

const at = '2026-01-02T03:04:05.000Z';
const rule = (id: string): TextReplacementRule =>
  ({ id, fromText: id, toText: 'x', caseSensitive: false, enabled: true, sortOrder: 0, createdAt: at, updatedAt: at });

let main: DatabaseType;
const rules = (): string[] => (main.prepare('SELECT id FROM text_replacement_rules ORDER BY id').all() as { id: string }[]).map(({ id }) => id);
const add = (tx: UnitOfWork<'main'>, id: string): void => tx.table(textReplacementRules).insert(rule(id));
const boom = (): never => { throw new Error('the harbor is closed'); };

beforeEach(() => {
  jest.clearAllMocks();
  const snapshot = snapshotJson as SchemaSnapshot;
  for (const name of Object.keys(mockOpen) as InstanceDatabase[]) {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');
    applySchema(db, snapshot.databases[name]);
    mockOpen[name] = db;
  }
  main = mockOpen.main!;
});
afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.QUILLTAP_JOB_CHILD;
  for (const db of Object.values(mockOpen)) db?.close();
});

describe('one unit', () => {
  it('commits what it wrote and answers what the body answers', () => {
    const answer = unitOfWork('main', 'harbor', (tx) => {
      expect(tx.target).toBe('main');
      expect(tx.db.inTransaction).toBe(true);
      add(tx, 'a');
      add(tx, 'b');
      return tx.table(textReplacementRules).count({});
    });
    expect(answer).toBe(2);
    expect(main.inTransaction).toBe(false);
    expect(rules()).toEqual(['a', 'b']);
  });

  it('takes the write lock at once', () => {
    const verbs: string[] = [];
    const traced = new (Database as unknown as new (file: string, options: object) => DatabaseType)(':memory:', {
      verbose: (sql: string) => verbs.push(sql),
    });
    mockOpen.main = traced;
    unitOfWork('main', 'harbor', () => undefined);
    expect(verbs).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    traced.close();
  });

  it('rolls everything back when a statement fails, and throws that error', () => {
    main.exec(`CREATE TRIGGER no_c BEFORE INSERT ON text_replacement_rules WHEN NEW.id = 'c' BEGIN SELECT RAISE(ABORT, 'no c'); END`);
    expect(() => unitOfWork('main', 'harbor', (tx) => {
      add(tx, 'a');
      tx.table(textReplacementRules).insertAll([rule('b'), rule('c')]);
    })).toThrow('no c');
    expect(rules()).toEqual([]);
    expect(main.inTransaction).toBe(false);
    unitOfWork('main', 'harbor', (tx) => add(tx, 'd'));
    expect(rules()).toEqual(['d']);
  });

  it('throws outside and inside a strict scope alike', async () => {
    expect(() => unitOfWork('main', 'harbor', boom)).toThrow('the harbor is closed');
    await expect(withStrictRepositoryFailures(async () => unitOfWork('main', 'harbor', boom))).rejects.toThrow('the harbor is closed');
  });

  it('a commit that fails is a failure: nothing is kept and nothing is announced', () => {
    main.pragma('foreign_keys = ON');
    main.exec(`CREATE TABLE quay (id TEXT PRIMARY KEY); CREATE TABLE berth (quay TEXT REFERENCES quay(id) DEFERRABLE INITIALLY DEFERRED)`);
    const announced = jest.fn();
    expect(() => unitOfWork('main', 'harbor', (tx) => {
      tx.db.prepare('INSERT INTO berth VALUES (?)').run('nowhere');
      tx.afterCommit(announced);
    })).toThrow(/FOREIGN KEY/);
    expect(announced).not.toHaveBeenCalled();
    expect(main.prepare('SELECT * FROM berth').all()).toEqual([]);
    expect(main.inTransaction).toBe(false);
  });

  it('a walker handed stepsInUnitsOn has each step in a unit of its own', () => {
    const atomically = stepsInUnitsOn('main', 'harbor walk');
    atomically(() => { main.exec(`UPDATE text_replacement_rules SET toText = 'y'`); unitOfWork('main', 'inner', (tx) => add(tx, 'a')); });
    expect(() => atomically(() => { unitOfWork('main', 'inner', (tx) => add(tx, 'b')); boom(); })).toThrow('the harbor is closed');
    expect(rules()).toEqual(['a']);
    expect(logger.debug).toHaveBeenCalledWith('Unit of work', expect.objectContaining({ who: 'harbor walk', depth: 1, outcome: 'committed' }));
  });

  it('says who asked when the database is not open', () => {
    mockOpen.main = null;
    expect(() => unitOfWork('main', 'Harbor watch', () => 1)).toThrow(/Harbor watch.*not initialized/);
    mockOpen.main = main;
  });
});

describe('the body is synchronous', () => {
  it('a promise is refused, nothing is written, and its own failure ends in the log', async () => {
    const late = jest.fn();
    const body = async (tx: UnitOfWork<'main'>): Promise<void> => {
      add(tx, 'a');
      await Promise.resolve();
      late();
      add(tx, 'b');
    };
    expect(() => unitOfWork('main', 'harbor', body as never)).toThrow(TypeError);
    expect(rules()).toEqual([]);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(late).toHaveBeenCalled();
    expect(rules()).toEqual([]);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('asynchronous body'), expect.objectContaining({ who: 'harbor' }));
  });
});

describe('nesting on one database', () => {
  it('both levels land with the outer commit', () => {
    unitOfWork('main', 'outer', (tx) => {
      add(tx, 'a');
      unitOfWork('main', 'inner', (inner) => add(inner, 'b'));
      add(tx, 'c');
    });
    expect(rules()).toEqual(['a', 'b', 'c']);
  });

  it('a caught failure undoes the inner part only', () => {
    unitOfWork('main', 'outer', (tx) => {
      add(tx, 'a');
      expect(() => unitOfWork('main', 'inner', (inner) => { add(inner, 'b'); boom(); })).toThrow('the harbor is closed');
      add(tx, 'c');
    });
    expect(rules()).toEqual(['a', 'c']);
  });

  it('an outer failure undoes an inner unit that ended well', () => {
    expect(() => unitOfWork('main', 'outer', () => {
      unitOfWork('main', 'inner', (inner) => add(inner, 'b'));
      boom();
    })).toThrow('the harbor is closed');
    expect(rules()).toEqual([]);
  });

  it('nests with a transaction of the driver, both ways round', () => {
    main.transaction(() => unitOfWork('main', 'harbor', (tx) => add(tx, 'a')))();
    unitOfWork('main', 'harbor', (tx) => {
      add(tx, 'b');
      expect(() => main.transaction(() => { main.exec('DELETE FROM text_replacement_rules'); boom(); })()).toThrow();
    });
    expect(rules()).toEqual(['a', 'b']);
  });

  it('when SQLite ends the transaction itself, no later write is saved on its own', () => {
    main.exec(`CREATE TRIGGER gone BEFORE INSERT ON text_replacement_rules WHEN NEW.id = 'bad' BEGIN SELECT RAISE(ROLLBACK, 'gone'); END`);
    const announced = jest.fn();
    let after: unknown;
    expect(() => unitOfWork('main', 'outer', (tx) => {
      add(tx, 'a');
      tx.afterCommit(announced);
      expect(() => unitOfWork('main', 'inner', (inner) => add(inner, 'bad'))).toThrow('gone');
      expect(() => unitOfWork('main', 'inner again', (inner) => add(inner, 'b'))).toThrow(UnitOfWorkClosedError);
      try { add(tx, 'c'); } catch (error) { after = error; }
      // The body goes on and ends as if all were well.
    })).toThrow();
    expect(after).toBeInstanceOf(UnitOfWorkClosedError);
    expect(rules()).toEqual([]);
    expect(announced).not.toHaveBeenCalled();
    unitOfWork('main', 'next', (tx) => add(tx, 'd'));
    expect(rules()).toEqual(['d']);
  });
});

describe('two databases', () => {
  const link = { id: 'l', groupId: 'g', mountPointId: 'm', createdAt: at, updatedAt: at };
  const links = (): number => (mockOpen.mountIndex!.prepare('SELECT COUNT(*) AS n FROM group_doc_mount_links').get() as { n: number }).n;

  it('a failed inner unit on another database takes the outer one down with it', () => {
    expect(() => unitOfWork('main', 'outer', (tx) => {
      add(tx, 'a');
      unitOfWork('mountIndex', 'inner', (inner) => { inner.table(groupDocMountLinks).insert(link); boom(); });
    })).toThrow('the harbor is closed');
    expect(rules()).toEqual([]);
    expect(links()).toBe(0);
  });

  it('an inner unit that has committed stands when the outer one fails, and has announced itself', () => {
    const announced: string[] = [];
    expect(() => unitOfWork('main', 'outer', (tx) => {
      tx.afterCommit(() => announced.push('main'));
      unitOfWork('mountIndex', 'inner', (inner) => {
        inner.table(groupDocMountLinks).insert(link);
        inner.afterCommit(() => announced.push('mount index'));
      });
      expect(announced).toEqual(['mount index']);
      boom();
    })).toThrow();
    expect(links()).toBe(1);
    expect(announced).toEqual(['mount index']);
  });

  it('a table of another database is refused when a cast lets it through', () => {
    expect(() => unitOfWork('main', 'harbor', (tx) => tx.table(groupDocMountLinks as never))).toThrow(QueryTranslationError);
    expect(() => unitOfWork('main', 'harbor', (tx: UnitOfWork) => { tx.table(logEntries); })).toThrow(/log_entries.*main/);
  });
});

describe('afterCommit', () => {
  it('runs in the order asked for, after the outer commit and before the call returns', () => {
    const seen: string[] = [];
    const note = (word: string) => () => { seen.push(`${word}:${main.inTransaction}:${rules().join('')}`); };
    unitOfWork('main', 'outer', (tx) => {
      tx.afterCommit(note('1'));
      unitOfWork('main', 'inner', (inner) => { inner.afterCommit(note('2')); add(inner, 'a'); });
      tx.afterCommit(note('3'));
      expect(seen).toEqual([]);
    });
    expect(seen).toEqual(['1:false:a', '2:false:a', '3:false:a']);
  });

  it('is dropped with the level that rolls back, and only that one', () => {
    const seen: string[] = [];
    const note = (word: string) => () => { seen.push(word); };
    unitOfWork('main', 'outer', (tx) => {
      tx.afterCommit(note('outer'));
      unitOfWork('main', 'sibling', (inner) => inner.afterCommit(note('sibling')));
      expect(() => unitOfWork('main', 'inner', (inner) => {
        inner.afterCommit(note('inner'));
        unitOfWork('main', 'innermost', (deep) => deep.afterCommit(note('innermost')));
        boom();
      })).toThrow();
    });
    expect(seen).toEqual(['outer', 'sibling']);
    expect(() => unitOfWork('main', 'outer', (tx) => { tx.afterCommit(note('lost')); boom(); })).toThrow();
    unitOfWork('main', 'next', () => undefined);
    expect(seen).toEqual(['outer', 'sibling']);
  });

  it('one that throws is logged, the rest run, and the caller gets its answer', async () => {
    const last = jest.fn();
    expect(unitOfWork('main', 'harbor', (tx) => {
      tx.afterCommit(boom);
      tx.afterCommit(async () => { throw new Error('late'); });
      tx.afterCommit(last);
      return 'saved';
    })).toBe('saved');
    expect(last).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(jest.mocked(logger.error).mock.calls.map(([, context]) => (context as { error: string }).error)).toEqual(['the harbor is closed', 'late']);
  });

  it('may open a unit of its own, whose work after its commit is not lost', () => {
    const seen: string[] = [];
    unitOfWork('main', 'first', (tx) => {
      tx.afterCommit(() => {
        unitOfWork('main', 'second', (next) => { add(next, 'b'); next.afterCommit(() => seen.push('second')); });
        seen.push('first');
      });
    });
    expect(seen).toEqual(['second', 'first']);
    expect(rules()).toEqual(['b']);
  });
});

describe('inside a transaction opened by hand around awaited calls', () => {
  it('joins it as a savepoint, and its work after the commit waits for that commit', async () => {
    const announced = jest.fn();
    main.exec('BEGIN IMMEDIATE');
    const held = holdAfterCommit('main', 'applier');
    unitOfWork('main', 'harbor', (tx) => { add(tx, 'a'); tx.afterCommit(announced); });
    await Promise.resolve();
    expect(() => unitOfWork('main', 'harbor', (tx) => { add(tx, 'b'); tx.afterCommit(announced); boom(); })).toThrow();
    expect(main.inTransaction).toBe(true);
    expect(announced).not.toHaveBeenCalled();
    main.exec('COMMIT');
    held.release();
    expect(announced).toHaveBeenCalledTimes(1);
    expect(rules()).toEqual(['a']);
    held.release();
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('drops that work with a rollback, and holds nothing afterwards', () => {
    const announced = jest.fn();
    main.exec('BEGIN IMMEDIATE');
    const held = holdAfterCommit('main', 'applier');
    expect(() => holdAfterCommit('main', 'another')).toThrow('held already');
    unitOfWork('main', 'harbor', (tx) => { add(tx, 'a'); tx.afterCommit(announced); });
    main.exec('ROLLBACK');
    held.drop();
    expect(announced).not.toHaveBeenCalled();
    expect(rules()).toEqual([]);
    unitOfWork('main', 'harbor', (tx) => tx.afterCommit(announced));
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('runs it at once, with a warning, when that transaction holds nothing', () => {
    const announced = jest.fn();
    main.transaction(() => unitOfWork('main', 'harbor', (tx) => tx.afterCommit(announced)))();
    expect(announced).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('runs before it'), expect.objectContaining({ who: 'harbor' }));
  });
});

describe('a handle dies with its level', () => {
  it('refuses every use once the call has returned, a table that was kept included', () => {
    let kept!: UnitOfWork<'main'>;
    let table!: Table<TextReplacementRule>;
    unitOfWork('main', 'harbor', (tx) => { kept = tx; table = tx.table(textReplacementRules); });
    for (const use of [
      () => kept.db,
      () => kept.table(textReplacementRules),
      () => kept.afterCommit(() => undefined),
      () => table.insert(rule('a')),
      () => table.count({}),
    ]) expect(use).toThrow(UnitOfWorkClosedError);
    expect(rules()).toEqual([]);
  });

  it('also while the outer unit is still open, and after a failure', () => {
    unitOfWork('main', 'outer', (tx) => {
      let kept!: UnitOfWork<'main'>;
      unitOfWork('main', 'inner', (inner) => { kept = inner; });
      expect(() => add(kept, 'a')).toThrow(/"inner"/);
      expect(() => unitOfWork('main', 'inner', (inner) => { kept = inner; boom(); })).toThrow();
      expect(() => add(kept, 'a')).toThrow(UnitOfWorkClosedError);
      add(tx, 'b');
    });
    expect(rules()).toEqual(['b']);
  });
});

describe('where nothing may be written', () => {
  it.each(['main', 'mountIndex', 'llmLogs'] as const)('the job child is refused before anything begins (%s)', (target) => {
    process.env.QUILLTAP_JOB_CHILD = '1';
    const body = jest.fn();
    const open = mockOpen[target];
    mockOpen[target] = null;
    expect(() => unitOfWork(target, 'Harbor watch', body as never)).toThrow(UnitOfWorkRefusedError);
    expect(() => unitOfWork(target, 'Harbor watch', body as never)).toThrow(/Harbor watch.*job child/);
    expect(body).not.toHaveBeenCalled();
    mockOpen[target] = open;
  });

  it('a dry scope is refused, except for the LLM logs', async () => {
    await runDry('bid', async () => {
      expect(() => unitOfWork('main', 'Harbor watch', (tx) => add(tx, 'a'))).toThrow(/Harbor watch.*dry run/);
      expect(() => unitOfWork('mountIndex', 'Harbor watch', () => 1)).toThrow(UnitOfWorkRefusedError);
      expect(unitOfWork('llmLogs', 'log', (tx) => tx.table(logEntries).count({}))).toBe(0);
    });
    expect(rules()).toEqual([]);
    expect(unitOfWork('main', 'after', () => 1)).toBe(1);
  });
});

describe('the log', () => {
  /** A clock that moves on by `ms` between the start and the end of a unit. */
  const clock = (ms: number): void => {
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => { const read = now; now += ms; return read; });
  };

  it('says who held the thread, where, how deep and for how long', () => {
    clock(LONG_UNIT_MS);
    unitOfWork('main', 'harbor', () => undefined);
    expect(logger.debug).toHaveBeenCalledWith('Unit of work', {
      target: 'main', who: 'harbor', depth: 1, durationMs: LONG_UNIT_MS, outcome: 'committed',
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns of a long one once, also when it failed', () => {
    clock(LONG_UNIT_MS + 1);
    expect(() => unitOfWork('main', 'outer', () => { unitOfWork('main', 'inner', () => undefined); boom(); })).toThrow();
    expect(jest.mocked(logger.debug).mock.calls.map(([, context]) => context)).toEqual([
      expect.objectContaining({ who: 'inner', depth: 2, outcome: 'committed' }),
      expect.objectContaining({ who: 'outer', depth: 1, outcome: 'rolled back' }),
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ who: 'outer' }));
  });
});

/** Never run: each line is there for the compiler (`npm run typecheck:tests`). */
export function typeCases(maybe: () => number | Promise<number>): void {
  // @ts-expect-error an async body
  unitOfWork('main', 'harbor', async () => 1);
  // @ts-expect-error a body that answers a promise
  unitOfWork('main', 'harbor', () => Promise.resolve());
  // @ts-expect-error a body that may answer a promise
  unitOfWork('main', 'harbor', () => maybe());
  // @ts-expect-error a table of another database
  unitOfWork('main', 'harbor', (tx) => tx.table(groupDocMountLinks).count({}));
  // @ts-expect-error an unknown column
  unitOfWork('main', 'harbor', (tx) => tx.table(textReplacementRules).count({ fromTxt: 'x' }));

  const written: number = unitOfWork('main', 'harbor', (tx) => tx.table(textReplacementRules).count({ id: 'x' }));
  const nothing: void = unitOfWork('main', 'harbor', () => { void written; });
  void nothing;
  // A method that takes a unit of any database can be handed one.
  const join = (tx: UnitOfWork): void => { tx.afterCommit(() => undefined); };
  unitOfWork('main', 'harbor', (tx) => join(tx));
}
