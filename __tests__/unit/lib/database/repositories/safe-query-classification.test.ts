/**
 * What becomes of a repository's failure (refactor 5.1, S1.P9), on real SQLite
 * files, so that every error is the driver's own:
 *
 *   - a database that could not answer is a `RepositoryReadError` with the
 *     cause, or the fallback, where a method still passes one;
 *   - a mistake in the code is thrown, fallback or not;
 *   - a constraint keeps its class and its code;
 *   - a stored row that does not fit its schema is an `InvalidRowError`;
 *   - a failure that passes through two guards is logged once;
 *   - a write's failure is never renamed.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
jest.mock('@/lib/database/manager', () => {
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async () => undefined),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => new SQLiteCollection(mockDb, name, [], [], [], [], []),
    })),
  };
});

import { logger } from '@/lib/logger';
import { rawQuery } from '@/lib/database/manager';
import { AbstractBaseRepository } from '@/lib/database/repositories/base.repository';
import { defineTable } from '@/lib/database/tables';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { requireSiblingDatabase, MOUNT_INDEX_DATABASE } from '@/lib/database/backends/sqlite/sibling-database';
import { classifyDatabaseError, isUniqueConstraintError } from '@/lib/database/sqlite-errors';
import { QueryTranslationError } from '@/lib/database/query-translation-error';
import { DatabaseUnavailableError, isRefusedBySchema, isSchemaError, isUnreadableError } from '@/lib/database/repository-errors';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { ProjectStoreUnavailableError } from '@/lib/projects/project-store/schema';
import { GroupStoreUnavailableError } from '@/lib/groups/group-store/schema';
import { databaseUnavailableError, invalidRowError, readError, sqliteError, type SqliteErrorCode } from '../../../../helpers/sqlite-fault';

// The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding is required by path.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const JarSchema = z.object({
  id: z.string(),
  label: z.string().min(3),
  shelfId: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
type Jar = z.infer<typeof JarSchema>;

class Jars extends AbstractBaseRepository<Jar> {
  constructor() {
    super(defineTable({ name: 'jars', database: 'main', schema: JarSchema }));
  }
  strictByLabel = (label: string) => this.findOneByFilterOrThrow({ label });
  softByLabel = (label: string) => this.findOneByFilter({ label });
  byLabel = (label: string) => this.findByFilter({ label });
  /** A read with a fallback, as most methods still have one. */
  soft = <R>(operation: () => Promise<R>, fallback: R) => this.safeQuery(operation, 'Error in a soft read', {}, fallback);
  strict = <R>(operation: () => Promise<R>) => this.safeQuery(operation, 'Error in a strict read');
}

/** The same table, with its base finders moved to throw. */
class ThrowingJars extends Jars {
  protected override readonly readFailure = 'throw';
}

const AT = '2026-01-01T00:00:00.000Z';
/** What the repository logged as an error. The collection beneath it logs each failed statement too. */
const errors = () => jest.mocked(logger.error).mock.calls.filter(([message]) => !String(message).startsWith('SQLite '));

let dir: string;
let holder: DatabaseType;
let jars: Jars;

beforeEach(() => {
  jest.mocked(logger.error).mockClear();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quilltap-safe-query-'));
  const file = path.join(dir, 'jars.db');
  holder = new Database(file);
  holder.exec(`
    CREATE TABLE shelves (id TEXT PRIMARY KEY);
    CREATE TABLE jars (id TEXT PRIMARY KEY, label TEXT NOT NULL UNIQUE, shelfId TEXT REFERENCES shelves(id), createdAt TEXT, updatedAt TEXT);
    INSERT INTO jars VALUES ('j1', 'plum', NULL, '${AT}', '${AT}'), ('j2', 'x', NULL, '${AT}', '${AT}');
  `);
  mockDb = new Database(file);
  mockDb.pragma('busy_timeout = 0');
  mockDb.pragma('foreign_keys = ON');
  jars = new Jars();
});

afterEach(() => {
  mockDb.close();
  holder.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const lockTheFile = () => holder.exec('BEGIN EXCLUSIVE');

describe('a mistake in the code is never an answer', () => {
  it('a query on a column that is not there rejects through a fallback', async () => {
    const asked = jars.soft(() => rawQuery<unknown[]>('SELECT "colour" FROM "jars"'), []);
    await expect(asked).rejects.toThrow('no such column');
    await expect(asked).rejects.toMatchObject({ code: 'SQLITE_ERROR' });
    expect(errors()).toEqual([['Error in a soft read', expect.objectContaining({ collection: 'jars', programmingError: true })]]);
  });

  it('so does a filter on one, a TypeError, and a value the driver cannot bind', async () => {
    await expect(jars.count({ colour: 'red' } as never)).rejects.toBeInstanceOf(QueryTranslationError);
    await expect(jars.soft(async () => (undefined as unknown as Jar).label, 'none')).rejects.toBeInstanceOf(TypeError);
    await expect(jars.soft(() => rawQuery<unknown[]>('SELECT ?', []), [])).rejects.toMatchObject({ name: 'RangeError' });
  });

  it('a refusal by the domain is thrown too, and is not called a mistake', async () => {
    class Refused extends Error {}
    await expect(jars.soft(async () => { throw new Refused('not today'); }, null)).rejects.toBeInstanceOf(Refused);
    expect(errors()[0][1]).not.toHaveProperty('programmingError');
  });
});

describe('a database that could not answer', () => {
  it('is a RepositoryReadError with the cause', async () => {
    lockTheFile();
    const asked = jars.strictByLabel('plum');
    await expect(asked).rejects.toMatchObject({
      name: 'RepositoryReadError',
      code: 'READ_FAILED',
      collection: 'jars',
      operation: 'Error finding entity by filter (strict)',
      cause: { code: 'SQLITE_BUSY' },
    });
    await expect(asked).rejects.toThrow('database is locked');
  });

  it('is still the fallback where a method passes one, unless its failures are to be seen', async () => {
    lockTheFile();
    await expect(jars.findById('j1')).resolves.toBeNull();
    await expect(jars.byLabel('plum')).resolves.toEqual([]);
    await expect(jars.count()).resolves.toBe(0);
    await expect(jars.exists('j1')).resolves.toBe(false);
    await expect(withStrictRepositoryFailures(() => jars.findById('j1'))).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('rejects from every base finder once the repository says so', async () => {
    const throwing = new ThrowingJars();
    expect(await throwing.findById('j1')).toMatchObject({ label: 'plum' });
    expect(await throwing.findById('nowhere')).toBeNull();
    expect((await throwing.findAll()).map((jar) => jar.id)).toEqual(['j1']);
    lockTheFile();
    for (const read of [
      () => throwing.findById('j1'), () => throwing.findAll(), () => throwing.byLabel('plum'),
      () => throwing.softByLabel('plum'), () => throwing.count(), () => throwing.exists('j1'),
    ]) {
      await expect(read()).rejects.toMatchObject({ code: 'READ_FAILED' });
    }
  });

  it('is logged once, however many guards it passes', async () => {
    lockTheFile();
    await expect(jars.strict(() => jars.strict(() => jars.strictByLabel('plum')))).rejects.toMatchObject({
      operation: 'Error finding entity by filter (strict)',
    });
    expect(errors()).toHaveLength(1);
  });

  it('covers a strict read inside a soft one, which still answers its fallback', async () => {
    lockTheFile();
    await expect(jars.soft(() => jars.strictByLabel('plum'), null)).resolves.toBeNull();
    expect(errors()).toHaveLength(1);
  });

  it('covers a table that is not there, damaged JSON and a closed handle', async () => {
    mockDb.exec('CREATE TABLE notes (tags TEXT)');
    mockDb.exec(`INSERT INTO notes VALUES ('["a')`);
    await expect(jars.strict(() => rawQuery('SELECT * FROM "cellar"'))).rejects.toMatchObject({ code: 'READ_FAILED' });
    await expect(jars.strict(() => rawQuery('SELECT j.value FROM notes, json_each(notes.tags) j'))).rejects.toMatchObject({ code: 'READ_FAILED' });
    mockDb.close();
    await expect(jars.strictByLabel('plum')).rejects.toMatchObject({ code: 'READ_FAILED' });
  });

  it('covers a sibling database that is degraded or was never opened', () => {
    const asked = (degraded: boolean) => () => requireSiblingDatabase(MOUNT_INDEX_DATABASE, () => degraded, () => null);
    expect(asked(true)).toThrow(DatabaseUnavailableError);
    expect(asked(true)).toThrow('degraded mode');
    expect(asked(false)).toThrow(DatabaseUnavailableError);
    expect(asked(false)).toThrow('not initialized');
  });
});

describe('a stored row that does not fit its schema', () => {
  it('is an InvalidRowError that names the row and not its value', async () => {
    const asked = jars.strictByLabel('x');
    await expect(asked).rejects.toMatchObject({ name: 'InvalidRowError', code: 'INVALID_ROW', collection: 'jars', id: 'j2' });
    const { issues, message } = await asked.catch((error) => error);
    expect(issues).toEqual([expect.stringMatching(/^label: /)]);
    expect(message).toContain('j2');
    expect(errors()).toEqual([['A stored row does not fit its schema', { collection: 'jars', id: 'j2', issues, code: 'INVALID_ROW', error: message }]]);
  });

  it('is still null from a soft finder, and left out of a list', async () => {
    expect(await jars.findById('j2')).toBeNull();
    expect((await jars.findAll()).map((jar) => jar.id)).toEqual(['j1']);
    await expect(new ThrowingJars().findById('j2')).rejects.toMatchObject({ code: 'INVALID_ROW', id: 'j2' });
  });
});

describe('a write is never renamed', () => {
  it.each([
    ['UNIQUE', { label: 'plum' }, 'SQLITE_CONSTRAINT_UNIQUE'],
    ['foreign-key', { label: 'pear', shelfId: 'nowhere' }, 'SQLITE_CONSTRAINT_FOREIGNKEY'],
  ])('a %s failure keeps its code', async (_kind, data, code) => {
    const made = jars.create(data);
    await expect(made).rejects.toMatchObject({ name: 'SqliteError', code });
    expect(isUniqueConstraintError(await made.catch((error) => error))).toBe(code === 'SQLITE_CONSTRAINT_UNIQUE');
  });

  it('so does a NOT NULL failure, from a read guard with a fallback as well', async () => {
    const insert = async () => { mockDb.exec(`INSERT INTO jars (id) VALUES ('j3')`); };
    await expect(jars.soft(insert, undefined)).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_NOTNULL' });
    await expect(jars.strict(insert)).rejects.toMatchObject({ code: 'SQLITE_CONSTRAINT_NOTNULL' });
  });

  it('a locked file is the driver\'s error, not a failed read', async () => {
    lockTheFile();
    await expect(jars.create({ label: 'pear' })).rejects.toMatchObject({ name: 'SqliteError', code: 'SQLITE_BUSY' });
    await expect(jars.delete('j1')).rejects.toMatchObject({ name: 'SqliteError', code: 'SQLITE_BUSY' });
  });

  it('a payload the schema refuses is still a ZodError', async () => {
    await expect(jars.create({ label: 'x' })).rejects.toBeInstanceOf(z.ZodError);
  });
});

describe('classifyDatabaseError', () => {
  it.each<[SqliteErrorCode, string]>([
    ['SQLITE_BUSY', 'environment'], ['SQLITE_BUSY_SNAPSHOT', 'environment'], ['SQLITE_LOCKED_SHAREDCACHE', 'environment'],
    ['SQLITE_IOERR_SHORT_READ', 'environment'], ['SQLITE_CORRUPT_VTAB', 'environment'], ['SQLITE_NOTADB', 'environment'],
    ['SQLITE_CANTOPEN', 'environment'], ['SQLITE_FULL', 'environment'], ['SQLITE_PROTOCOL', 'environment'],
    ['SQLITE_NOMEM', 'environment'], ['SQLITE_INTERRUPT', 'environment'], ['SQLITE_SCHEMA', 'environment'],
    ['SQLITE_CONSTRAINT', 'constraint'], ['SQLITE_CONSTRAINT_TRIGGER', 'constraint'], ['SQLITE_CONSTRAINT_CHECK', 'constraint'],
    ['SQLITE_ERROR', 'programming'], ['SQLITE_MISUSE', 'programming'], ['SQLITE_RANGE', 'programming'], ['SQLITE_READONLY', 'programming'],
  ])('%s is %s', (code, expected) => {
    expect(classifyDatabaseError(sqliteError(code))).toBe(expected);
  });

  it('sorts what carries no code of its own', () => {
    expect(classifyDatabaseError(sqliteError('SQLITE_ERROR', 'no such table: llm_logs'))).toBe('environment');
    expect(classifyDatabaseError(databaseUnavailableError())).toBe('environment');
    expect(classifyDatabaseError(new QueryTranslationError('no'))).toBe('programming');
    expect(classifyDatabaseError(new Error('database is locked'))).toBeNull();
    for (const nothing of [null, undefined, 'SQLITE_BUSY', 7, {}]) expect(classifyDatabaseError(nothing)).toBeNull();
  });
});

describe('isUnreadableError', () => {
  it('knows every member of the family, and an error from another copy of the module', () => {
    let twin!: typeof import('@/lib/database/repository-errors');
    jest.isolateModules(() => { twin = require('@/lib/database/repository-errors'); });
    const other = new twin.RepositoryReadError('jars', 'Error', { cause: null });
    for (const error of [
      readError('jars'), invalidRowError('jars', 'j1'), other,
      new CharacterVaultUnavailableError('c1', null), new ProjectStoreUnavailableError('p1', null), new GroupStoreUnavailableError('g1', null),
    ]) {
      expect(isUnreadableError(error)).toBe(true);
    }
    for (const error of [databaseUnavailableError(), sqliteError('SQLITE_BUSY'), new Error('x'), null, 'unreadable']) {
      expect(isUnreadableError(error)).toBe(false);
    }
  });
});

describe('isRefusedBySchema', () => {
  it('knows a refused payload and a damaged stored row, and nothing that could not be read or written', () => {
    const { error: payload } = z.object({ label: z.string() }).safeParse({});
    expect([payload, invalidRowError('jars', 'j1')].map(isRefusedBySchema)).toEqual([true, true]);
    expect([payload, invalidRowError('jars', 'j1')].map(isSchemaError)).toEqual([true, false]);
    for (const error of [
      readError('jars'), databaseUnavailableError(), sqliteError('SQLITE_IOERR'), sqliteError('SQLITE_CONSTRAINT_UNIQUE'),
      new CharacterVaultUnavailableError('c1', null), new Error('ZodError'), null, 'ZodError',
    ]) {
      expect(isRefusedBySchema(error)).toBe(false);
    }
  });
});
