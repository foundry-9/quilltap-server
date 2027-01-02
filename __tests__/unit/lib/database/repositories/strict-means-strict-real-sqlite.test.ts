/**
 * A strict read reports every failure (refactor 5.1, S1.P1).
 *
 * "Strict" is a promise in a method's name (`…OrThrow`) or made by a scope
 * (`withStrictRepositoryFailures`): nothing found means that the read was made
 * and found nothing. `findByIdsWithContentOrThrow` broke it. It called a
 * helper that had already turned the failure into `[]`, so a delete, an export
 * and two sweeps took "could not be read" for "no such file".
 *
 * Runs every repository on real in-memory databases. The strict methods are
 * found by name, so a new `…OrThrow` is covered as soon as it exists; one that
 * takes arguments needs a line in `STRICT_ARGS`, and the suite says so. Each
 * failure is made as the real one happens: the tables are dropped under a
 * repository that has already used them, or the database is not open.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

/** The main database, or null while it is not open. */
let mockMainDb: DatabaseType | null = null;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  const open = () => {
    if (!mockMainDb) throw new Error('unable to open database file');
    return mockMainDb;
  };
  const collection = (name: string) => {
    const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
    return new SQLiteCollection(open(), name, jsonColumns, arrayColumns, booleanColumns, [], []);
  };
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      const db = open();
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) db.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => open().prepare(sql).all(...params)),
    getCollection: jest.fn(async (name: string) => collection(name)),
    getDatabaseAsync: jest.fn(async () => {
      open();
      return { getCollection: collection };
    }),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockMainDb,
}));

import { createRepositories } from '@/lib/database/repositories';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const ID = '55555555-5555-4555-8555-555555555555';

/** Arguments for the strict methods that take some, by method name. */
const STRICT_ARGS: Record<string, unknown[]> = {
  countOrThrow: [],
  findByFilterOrThrow: [{ id: ID }],
  findOneByFilterOrThrow: [{ id: ID }],
  findByIdsWithContentOrThrow: [[ID]],
  findByLinkIdsOrThrow: [[ID]],
  findSubjectsByLinkIdsOrThrow: [[ID]],
};

type RepositoryRead = [repo: string, method: string, args: unknown[], empty: unknown];

/** The repositories whose reads throw under their plain names (S1.P16), with what each read answers when it finds nothing. */
const THROWING_READS: RepositoryRead[] = [
  ['docMountLinkMeta', 'findLinkIdsFiledFor', [[ID]], []],
  ['docMountLinkMeta', 'findFilingTimes', [ID], new Map()],
  ['docMountBlobs', 'findById', [ID], null],
  ['docMountBlobs', 'findByFileId', [ID], null],
  ['docMountBlobs', 'readData', [ID], null],
  ['docMountBlobs', 'readDataByFileId', [ID], null],
  ['docMountBlobs', 'findByMountPointAndPath', [ID, 'maps/pier.webp'], null],
  ['docMountBlobs', 'findByLinkId', [ID], null],
  ['docMountBlobs', 'listByMountPoint', [ID], []],
  ['docMountBlobs', 'listByMountPoint', [ID, { folder: 'maps' }], []],
  ['docMountBlobs', 'listUnextractedByExtensions', [['.pdf']], []],
  ['docMountDocuments', 'findById', [ID], null],
  ['docMountDocuments', 'findAll', [], []],
  ['docMountDocuments', 'findExistingIds', [[ID]], new Set()],
  ['docMountDocuments', 'count', [], 0],
  ['docMountDocuments', 'exists', [ID], false],
  ['docMountDocuments', 'findByFileId', [ID], null],
  ['docMountDocuments', 'findByMountPointAndPath', [ID, 'notes/harbour.md'], null],
  ['docMountDocuments', 'findManyByMountPointsAndPath', [[ID], 'properties.json'], []],
  ['docMountDocuments', 'findManyByMountPointsInFolder', [[ID], 'Wardrobe', '.md'], []],
  ['docMountDocuments', 'findManyInFolderContaining', ['Inventory', '.json', ['bow']], []],
  ['docMountDocuments', 'findByMountPointId', [ID], []],
  ['docMountLinkMeta', 'readEveryOfLinks', [[ID]], { rows: [], skipped: [] }],
  ['docMountLinkMeta', 'readEveryInMountPoints', [[ID]], { rows: [], skipped: [] }],
];

/** Every read of the other repositories that hold a raw connection of their own, with what each answers when it finds nothing. */
const SCOPED_READS: RepositoryRead[] = [
  ['docMountFileLinks', 'listTextWithoutChunks', [], []],
  ['docMountLinkMeta', 'findByLinkIds', [[ID]], new Map()],
  ['docMountLinkMeta', 'findByGenerationKey', ['key-1'], []],
  ['docMountLinkMeta', 'findLinksBySubject', [ID], []],
  ['docMountLinkMeta', 'findLinksBySubjects', [[ID]], new Map()],
  ['docMountLinkMeta', 'findSubjectsByLinkIds', [[ID]], new Map()],
  ['docMountLinkMeta', 'findByTag', [ID], []],
  ['docMountLinkMeta', 'findTagUsageCounts', [], new Map()],
  ['docMountLinkMeta', 'findGeneratedImages', [], []],
  ['docMountLinkMeta', 'findInMountPoints', [[ID]], []],
  ['docMountLinkMeta', 'findModerationBySha256s', [['ab'], ['moderated']], []],
  ['docMountLinkAliases', 'findLinkIdByLegacyFileId', [ID], null],
  ['docMountLinkAliases', 'findLinkIdsByLegacyFileIds', [[ID]], new Map()],
  ['docMountLinkAliases', 'findLegacyFileIdsByLinkId', [ID], []],
];

/** The ordinary finders over the joined link view: their own fallback is theirs to keep. */
const SOFT_LINK_READS: Array<[method: string, args: unknown[], empty: unknown]> = [
  ['findByMountPointId', [ID], []],
  ['findByMountPointAndPath', [ID, 'notes/harbour.md'], null],
  ['findByFileId', [ID], []],
  ['findInStoreBySha256', [ID, ['ab']], []],
  ['findBySha256', ['ab'], []],
  ['findByIdWithContent', [ID], null],
  ['findByIdsWithContent', [[ID]], []],
  ['findByLinkGroupId', [ID], []],
];

type AnyRepository = Record<string, (...args: unknown[]) => Promise<unknown>>;
type Repositories = Record<string, AnyRepository>;

const globals = globalThis as Record<string, unknown>;
let opened: DatabaseType[] = [];

function openDatabase(): DatabaseType {
  const db: DatabaseType = new Database(':memory:');
  registerTextCodecFunction(db);
  opened.push(db);
  return db;
}

/** Three databases, and repositories that have used none of them yet. */
function openAll(): Repositories {
  mockMainDb = openDatabase();
  globals.__quilltapMountIndexDatabase = openDatabase();
  globals.__quilltapMountIndexDegraded = false;
  globals.__quilltapLLMLogsDatabase = openDatabase();
  globals.__quilltapLLMLogsDegraded = false;
  return createRepositories() as unknown as Repositories;
}

/** None of the three opened. */
function openNone(): Repositories {
  closeAll();
  return createRepositories() as unknown as Repositories;
}

/** The two sibling databases are open and marked degraded, as after a failed integrity check. */
function openDegraded(): Repositories {
  const repos = openAll();
  globals.__quilltapMountIndexDegraded = true;
  globals.__quilltapLLMLogsDegraded = true;
  return repos;
}

function closeAll(): void {
  for (const db of opened) db.close();
  opened = [];
  mockMainDb = null;
  globals.__quilltapMountIndexDatabase = undefined;
  globals.__quilltapMountIndexDegraded = undefined;
  globals.__quilltapLLMLogsDatabase = undefined;
  globals.__quilltapLLMLogsDegraded = undefined;
}

/** Make the tables the joined reads reach across repositories, as boot's structural check does. */
async function ensureStoreTables(repos: Repositories): Promise<void> {
  for (const [key, repo] of Object.entries(repos)) {
    if (key.startsWith('docMount')) expect([key, await repo.verifyStructure()]).toEqual([key, null]);
  }
}

function dropEveryTable(): void {
  for (const db of opened) {
    db.pragma('foreign_keys = OFF');
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as Array<{ name: string }>;
    for (const { name } of tables) db.exec(`DROP TABLE IF EXISTS "${name}"`);
    // The API keys' reader runs its DDL before every read, and would answer
    // from the empty table it had just made again.
    db.pragma('query_only = ON');
  }
}

/** Every method of `repo`, its base classes' included, whose name ends in `OrThrow`. */
function strictMethodsOf(repo: object): string[] {
  const names = new Set<string>();
  for (let proto = Object.getPrototypeOf(repo); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) if (name.endsWith('OrThrow')) names.add(name);
  }
  return [...names].sort();
}

function strictReads(repos: Repositories): Array<{ label: string; read: () => Promise<unknown> }> {
  return Object.entries(repos).flatMap(([key, repo]) =>
    strictMethodsOf(repo).map((method) => ({
      label: `${key}.${method}`,
      read: () => repo[method](...(STRICT_ARGS[method] ?? [])),
    })));
}

/** The reads that answered, each with its answer. A strict read of a broken database has none. */
async function whichAnswered(reads: Array<{ label: string; read: () => Promise<unknown> }>): Promise<string[]> {
  const answered: string[] = [];
  for (const { label, read } of reads) {
    try {
      answered.push(`${label} answered ${JSON.stringify(await read())}`);
    } catch {
      // It reported the failure.
    }
  }
  return answered;
}

afterEach(closeAll);

describe('a method named …OrThrow', () => {
  it('is found by name, and its arguments are known', () => {
    const repos = openAll();
    const unknown = Object.entries(repos).flatMap(([key, repo]) =>
      strictMethodsOf(repo).filter((method) => repo[method].length > 0 && !(method in STRICT_ARGS)).map((method) => `${key}.${method}`));

    expect(unknown).toEqual([]);
    expect(strictReads(repos).map(({ label }) => label)).toEqual(expect.arrayContaining([
      'docMountFileLinks.findByIdsWithContentOrThrow',
      'docMountLinkMeta.findByLinkIdsOrThrow',
      'connections.getApiKeysOrThrow',
      'memories.findAllOrThrow',
      'projects.findAllRawOrThrow',
      'llmLogs.countOrThrow',
    ]));
  });

  it('answers while the tables are there, and rejects once they are gone', async () => {
    const repos = openAll();
    await ensureStoreTables(repos);
    const reads = strictReads(repos);
    for (const { label, read } of reads) {
      await read().catch((error: Error) => { throw new Error(`${label} failed on a sound database: ${error.message}`); });
    }

    dropEveryTable();

    expect(await whichAnswered(reads)).toEqual([]);
  });

  it('rejects when no database is open', async () => {
    expect(await whichAnswered(strictReads(openNone()))).toEqual([]);
  });

  it('rejects when the mount index and the logs are degraded', async () => {
    const siblings = strictReads(openDegraded()).filter(({ label }) => /^(docMount|llmLogs|logEntries)/.test(label));
    expect(siblings.length).toBeGreaterThan(0);
    expect(await whichAnswered(siblings)).toEqual([]);
  });
});

describe('the ordinary finders over stored files', () => {
  it.each(SOFT_LINK_READS)('%s keeps its own fallback', async (method, args, empty) => {
    const repos = openAll();
    await ensureStoreTables(repos);
    dropEveryTable();
    await expect(repos.docMountFileLinks[method](...args)).resolves.toEqual(empty);
    await expect(openNone().docMountFileLinks[method](...args)).resolves.toEqual(empty);
  });

  it.each(SOFT_LINK_READS)('%s rejects inside the strict scope', async (method, args) => {
    const repos = openAll();
    await ensureStoreTables(repos);
    dropEveryTable();
    await expect(withStrictRepositoryFailures(() => repos.docMountFileLinks[method](...args))).rejects.toThrow(/no such table/);
    const unopened = openNone();
    await expect(withStrictRepositoryFailures(() => unopened.docMountFileLinks[method](...args))).rejects.toThrow(/not initialized/);
  });
});

describe('a repository whose reads throw', () => {
  it.each(['docMountBlobs', 'docMountDocuments'])('%s has every read of its own listed', (key) => {
    const missing = Object.getOwnPropertyNames(Object.getPrototypeOf(openAll()[key]))
      .filter((name) => /^(find|list|readData)/.test(name))
      .filter((name) => !THROWING_READS.some(([repo, method]) => repo === key && method === name));
    expect(missing).toEqual([]);
  });

  it.each(THROWING_READS)('%s.%s answers empty for nothing, and rejects when it could not read', async (key, method, args, empty) => {
    const repos = openAll();
    await ensureStoreTables(repos);
    const read = () => repos[key][method](...args);
    await expect(read()).resolves.toEqual(empty);

    dropEveryTable();

    await expect(read()).rejects.toMatchObject({ code: 'READ_FAILED', message: expect.stringMatching(/no such table/) });
    await expect(openNone()[key][method](...args)).rejects.toMatchObject({ code: 'READ_FAILED', message: expect.stringMatching(/not initialized/) });
  });
});

describe('a read inside withStrictRepositoryFailures', () => {
  it('covers every read of the two repositories', () => {
    const repos = openAll();
    const missing = ['docMountLinkMeta', 'docMountLinkAliases'].flatMap((key) =>
      Object.getOwnPropertyNames(Object.getPrototypeOf(repos[key]))
        .filter((name) => /^(find|list|read)/.test(name) && !name.endsWith('OrThrow'))
        // They have no fallback to suspend: they throw in or out of the scope.
        .filter((name) => name !== 'findAllWithLiveLink' && name !== 'findLinkIdsFiledFor' && name !== 'findFilingTimes' && !name.startsWith('readEvery'))
        .filter((name) => !SCOPED_READS.some(([repo, method]) => repo === key && method === name))
        .map((name) => `${key}.${name}`));
    expect(missing).toEqual([]);
  });

  it.each(SCOPED_READS)('%s.%s rejects on a missing table and on an unopened database', async (key, method, args, empty) => {
    const repos = openAll();
    await ensureStoreTables(repos);
    const read = () => repos[key][method](...args);
    // A sound database with nothing in it is "nothing there", in the scope too.
    await expect(withStrictRepositoryFailures(read)).resolves.toEqual(empty);

    dropEveryTable();

    await expect(withStrictRepositoryFailures(read)).rejects.toThrow(/no such table/);
    // Outside the scope the fallback stands.
    await expect(read()).resolves.toEqual(empty);

    const unopened = openNone();
    await expect(withStrictRepositoryFailures(() => unopened[key][method](...args))).rejects.toThrow(/not initialized/);
    await expect(unopened[key][method](...args)).resolves.toEqual(empty);
  });

  it('reports logs that cannot be opened to the profile-column check', async () => {
    const sound = openAll();
    expect(await sound.llmLogs.hasProfileAttributionColumns()).toBe(true);
    for (const repos of [openNone(), openDegraded()]) {
      const check = async () => repos.llmLogs.hasProfileAttributionColumns();
      await expect(withStrictRepositoryFailures(check)).rejects.toThrow(/LLM logs/);
      await expect(check()).resolves.toBe(false);
    }
  });
});
