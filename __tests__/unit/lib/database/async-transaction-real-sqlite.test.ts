/**
 * The door for a transaction held open around awaited calls (refactor 5.1,
 * S3.P4), on real SQLite.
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

import { withAsyncTransaction } from '@/lib/database/async-transaction';
import { collectionOf } from '@/lib/database/backends/sqlite/backend';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { textReplacementRules } from '@/lib/database/tables/settings';
import { unitOfWork } from '@/lib/database/unit-of-work';
import { logger } from '@/lib/logger';
import type { TextReplacementRule } from '@/lib/schemas/text-replacement.types';
import snapshotJson from '@/migrations/bootstrap/current-schema.generated.json';
import { applySchema, type InstanceDatabase, type SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';

// The bare name is mocked in the unit suite; this is the real driver.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3')) as new (file: string) => DatabaseType;

const at = '2026-01-02T03:04:05.000Z';
const rule = (id: string): TextReplacementRule =>
  ({ id, fromText: id, toText: 'x', caseSensitive: false, enabled: true, sortOrder: 0, createdAt: at, updatedAt: at });

let main: DatabaseType;
const rules = () => collectionOf<TextReplacementRule>(main, textReplacementRules);
const add = (id: string) => rules().insertOne(rule(id));
const stored = (): string[] =>
  (main.prepare('SELECT id FROM text_replacement_rules ORDER BY id').all() as { id: string }[]).map(({ id }) => id);
const errors = () => jest.mocked(logger.error).mock.calls.map(([message, context]) => ({ message, ...(context as object) }));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A transaction that stays open until `finish` is called, and has begun when this resolves. */
async function heldOpen(fails = false) {
  let finish: () => void = () => {};
  const done = withAsyncTransaction('main', 'the harbor', async () => {
    await add('own');
    await new Promise<void>((resolve) => { finish = resolve; });
    if (fails) throw new Error('the harbor is closed');
  }).then(() => 'committed', (error: Error) => error.message);
  while (!main.inTransaction) await Promise.resolve();
  return { finish: () => { finish(); return done; } };
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const name of Object.keys(mockOpen) as InstanceDatabase[]) {
    const db = new Database(':memory:');
    applySchema(db, (snapshotJson as SchemaSnapshot).databases[name]);
    mockOpen[name] = db;
  }
  main = mockOpen.main!;
});
afterEach(() => {
  jest.restoreAllMocks();
  for (const db of Object.values(mockOpen)) db?.close();
});

describe('one transaction', () => {
  it('commits what its body wrote and answers what it answers', async () => {
    const answer = await withAsyncTransaction('main', 'the harbor', async () => {
      await add('a');
      await add('b');
      return main.inTransaction;
    });
    expect(answer).toBe(true);
    expect(main.inTransaction).toBe(false);
    expect(stored()).toEqual(['a', 'b']);
    expect(errors()).toEqual([]);
  });

  it('rolls everything back when the body fails, and throws that error', async () => {
    await expect(withAsyncTransaction('main', 'the harbor', async () => {
      await add('a');
      await add('a');
    })).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' });
    expect(main.inTransaction).toBe(false);
    expect(stored()).toEqual([]);
  });

  it('rolls back when the commit itself is refused', async () => {
    main.pragma('foreign_keys = ON');
    main.exec('CREATE TABLE child (ref TEXT REFERENCES text_replacement_rules(id) DEFERRABLE INITIALLY DEFERRED)');
    await expect(withAsyncTransaction('main', 'the harbor', async () => {
      await add('a');
      main.exec("INSERT INTO child VALUES ('nobody')");
    })).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' });
    expect(main.inTransaction).toBe(false);
    expect(stored()).toEqual([]);
  });

  it('throws the first error when SQLite has ended the transaction by itself', async () => {
    main.exec(`CREATE TRIGGER full BEFORE INSERT ON text_replacement_rules WHEN NEW.id = 'b' BEGIN SELECT RAISE(ROLLBACK, 'disk is full'); END`);
    await expect(withAsyncTransaction('main', 'the harbor', async () => {
      await add('a');
      await add('b');
    })).rejects.toThrow('disk is full');
    expect(stored()).toEqual([]);
    expect(errors().filter(({ message }) => /transaction/i.test(String(message)))).toEqual([]);
  });
});

describe('several', () => {
  it('on one database run one after the other, and a failed one does not stop the next', async () => {
    const seen: string[] = [];
    const run = (id: string, fails = false) => withAsyncTransaction('main', id, async () => {
      seen.push(`${id} in`);
      await add(id);
      await pause(5);
      if (fails) throw new Error(`${id} failed`);
      seen.push(`${id} out`);
    });
    const results = await Promise.allSettled([run('a'), run('b', true), run('c')]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(seen).toEqual(['a in', 'a out', 'b in', 'c in', 'c out']);
    expect(stored()).toEqual(['a', 'c']);
  });

  it('nest across databases in the order main, mount index, LLM logs, each with its own commit', async () => {
    await expect(withAsyncTransaction('main', 'outer', async () => {
      await add('a');
      await withAsyncTransaction('mountIndex', 'inner', async () => {
        mockOpen.mountIndex!.exec('CREATE TABLE kept (id TEXT)');
        await withAsyncTransaction('llmLogs', 'innermost', async () => undefined);
      });
      throw new Error('the outer one failed');
    })).rejects.toThrow('the outer one failed');
    expect(stored()).toEqual([]);
    expect(mockOpen.mountIndex!.prepare('SELECT * FROM kept').all()).toEqual([]);

    await expect(withAsyncTransaction('mountIndex', 'outer', () => withAsyncTransaction('main', 'inner', async () => undefined)))
      .rejects.toThrow(/turns nest in the order/);
  });

  it('one inside another on the same database is refused, and the outer one can go on', async () => {
    await withAsyncTransaction('main', 'outer', async () => {
      await add('a');
      await expect(withAsyncTransaction('main', 'inner', () => add('b'))).rejects.toThrow('"inner" cannot begin a transaction');
    });
    expect(stored()).toEqual(['a']);
  });
});

describe('work after a commit', () => {
  const unit = (seen: string[]) => unitOfWork('main', 'a unit', (tx) => {
    tx.table(textReplacementRules).insert(rule('a'));
    tx.afterCommit(() => seen.push(`after:${main.inTransaction}`));
  });

  it('of a unit of work inside waits for this commit', async () => {
    const seen: string[] = [];
    await withAsyncTransaction('main', 'the harbor', async () => {
      unit(seen);
      await Promise.resolve();
      seen.push('body ends');
    });
    expect(seen).toEqual(['body ends', 'after:false']);
    expect(jest.mocked(logger.warn)).not.toHaveBeenCalled();
  });

  it('is dropped with a rollback, and the next transaction has none of it', async () => {
    const seen: string[] = [];
    await expect(withAsyncTransaction('main', 'the harbor', async () => {
      unit(seen);
      throw new Error('no');
    })).rejects.toThrow('no');
    await withAsyncTransaction('main', 'the next', async () => undefined);
    expect(seen).toEqual([]);
  });
});

describe('a body that waits for something other than the database', () => {
  const WAITED = 'A transaction waited for something other than the database while it was open';

  it.each([
    ['a timer', () => pause(1)],
    ['the event loop', () => new Promise<void>((resolve) => setImmediate(resolve))],
  ])('is logged at error in production: %s', async (_what, wait) => {
    jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'production' });
    // Whichever phase of the event loop it begins in.
    for (const begin of [() => pause(0), () => new Promise<void>((resolve) => setImmediate(resolve))]) {
      jest.mocked(logger.error).mockClear();
      await begin();
      await withAsyncTransaction('main', 'the harbor', async () => { await wait(); }, { jobId: 'job-1' });
      expect(errors()).toEqual([expect.objectContaining({ message: WAITED, target: 'main', who: 'the harbor', jobId: 'job-1' })]);
    }
  });

  it('is logged when it then fails as well', async () => {
    await expect(withAsyncTransaction('main', 'the harbor', async () => {
      await pause(1);
      throw new Error('no');
    })).rejects.toThrow('no');
    expect(errors()).toEqual([expect.objectContaining({ message: WAITED, committed: false })]);
  });

  it('is not one that only awaits the database, however long that takes', async () => {
    await withAsyncTransaction('main', 'the harbor', async () => {
      const until = Date.now() + 20;
      for (let i = 0; Date.now() < until; i++) await add(`r-${i}`);
    });
    expect(errors()).toEqual([]);
  });
});

describe('a write from outside the holder', () => {
  const foreign = () => errors().filter(({ message }) => String(message).startsWith('A write landed in'));

  it.each<[string, () => unknown, string]>([
    ['insertOne', () => add('x'), 'text_replacement_rules.insertOne'],
    ['insertMany', () => rules().insertMany([rule('x')]), 'Insert rows into text_replacement_rules'],
    ['updateOne', () => rules().updateOne({ id: 'own' }, { $set: { toText: 'y' } }), 'text_replacement_rules.updateOne'],
    ['updateMany', () => rules().updateMany({}, { $set: { toText: 'y' } }), 'text_replacement_rules.updateMany'],
    ['findOneAndUpdate', () => rules().findOneAndUpdate({ id: 'own' }, { $set: { toText: 'y' } }), 'text_replacement_rules.findOneAndUpdate'],
    ['deleteOne', () => rules().deleteOne({ id: 'own' }), 'text_replacement_rules.deleteOne'],
    ['deleteMany', () => rules().deleteMany({ id: 'own' }), 'text_replacement_rules.deleteMany'],
    ['a unit of work', () => unitOfWork('main', 'a request', () => undefined), 'a request'],
  ])('is logged at error, once, and goes on: %s', async (_how, write, named) => {
    const open = await heldOpen();
    await write();
    try { await write(); } catch { /* the same row twice */ }
    expect(foreign()).toEqual([expect.objectContaining({ target: 'main', heldBy: 'the harbor', write: named })]);
    expect(await open.finish()).toBe('committed');
  });

  it('is lost when the transaction fails, which is why it is told', async () => {
    const open = await heldOpen(true);
    await add('x');
    expect(foreign()).toHaveLength(1);
    expect(await open.finish()).toBe('the harbor is closed');
    expect(stored()).toEqual([]);
  });

  it('is told of on that database only, and no longer once the transaction has ended', async () => {
    const open = await heldOpen();
    unitOfWork('mountIndex', 'a request', () => undefined);
    await open.finish();
    await add('x');
    expect(foreign()).toEqual([]);
  });

  it('is none when it takes a turn: it waits', async () => {
    const open = await heldOpen(true);
    const waited = withConnectionTurn('main', 'a claim', () => add('x'));
    await open.finish();
    await waited;
    expect(foreign()).toEqual([]);
    expect(stored()).toEqual(['x']);
  });

  it('a read is not one', async () => {
    const open = await heldOpen();
    await rules().find({});
    await rules().countDocuments({});
    expect(foreign()).toEqual([]);
    await open.finish();
  });
});
