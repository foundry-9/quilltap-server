/**
 * The `db` verbs know which of their flags take a value (#491), and `--port`
 * may sit before the verb (#494).
 *
 * `parseSubArgs` used to give any `--flag` the word after it, so `db find
 * character --json Lorian` lost its query to `--json` and printed every
 * character as a table; and it never checked a flag's name, so `db chats
 * --limt 3` returned the default 50 rows. Each verb now declares its boolean
 * and value flags and anything else is refused.
 *
 * The databases are stand-ins that record the SQL they are asked to run.
 *
 * @jest-environment node
 */

'use strict';

const db = require('../db-commands');
const { parse } = require('./helpers/invoke');

/** `quilltap db <argv>` through the CLI's parser, run against a stand-in database. */
async function runVerb(argv, ctx) {
  const parsed = parse(['db', ...argv]);
  return db.runVerb(parsed.entry.handler[1], parsed, ctx);
}

const CHAR_ID = '11111111-2222-3333-4444-555555555555';

let stdout;
let queries;

function fakeDb(rowsFor) {
  return {
    prepare: (sql) => ({
      all: (...params) => { queries.push({ sql, params }); return rowsFor(sql, params); },
      get: (...params) => { queries.push({ sql, params }); return rowsFor(sql, params)[0]; },
    }),
    close: () => {},
  };
}

function ctxWith(rowsFor) {
  return {
    dataDir: '/nowhere',
    pepper: null,
    openMain: () => fakeDb(rowsFor),
    openLogs: () => fakeDb(rowsFor),
    openMounts: () => { throw new Error('no mount index here'); },
  };
}

beforeEach(() => {
  stdout = [];
  queries = [];
  jest.spyOn(console, 'log').mockImplementation((...a) => { stdout.push(a.join(' ')); });
  jest.spyOn(console, 'table').mockImplementation(() => { stdout.push('<table>'); });
  jest.spyOn(process.stdout, 'write').mockImplementation((s) => { stdout.push(String(s)); return true; });
});

afterEach(() => jest.restoreAllMocks());

describe('a boolean flag does not take the next word', () => {
  it('db find character --json Lorian searches for Lorian and prints JSON', async () => {
    const ctx = ctxWith((sql) => (/LIKE/.test(sql) ? [{ id: CHAR_ID, name: 'Lorian', mp: null }] : []));
    await runVerb(['find', 'character', '--json', 'Lorian'], ctx);

    const like = queries.find((q) => /LIKE/.test(q.sql));
    expect(like).toBeDefined();
    expect(like.params[0]).toBe('%Lorian%');
    const rows = JSON.parse(stdout.join(''));
    expect(rows).toEqual([expect.objectContaining({ id: CHAR_ID, name: 'Lorian' })]);
  });

  it('db message --json <id> reads that message', async () => {
    const ctx = ctxWith((sql) => (/FROM chat_messages/.test(sql) ? [{ id: 'm-1', content: 'hello' }] : []));
    await runVerb(['message', '--json', 'm-1'], ctx);
    expect(queries[0].params).toEqual(['m-1']);
    expect(JSON.parse(stdout.join('')).id).toBe('m-1');
  });

  it('a value flag still takes its value, in either spelling', async () => {
    const ctx = ctxWith(() => []);
    await runVerb(['chats', '--limit', '3'], ctx);
    await runVerb(['chats', '--limit=4'], ctx);
    expect(queries.map((q) => q.params[q.params.length - 1])).toEqual([3, 4]);
  });
});

describe('an unknown flag is refused', () => {
  it.each([
    [['chats', '--limt', '3']],
    [['find', 'character', '--jsno', 'Lorian']],
    [['optimize', '--wirte']],
    [['schema', '--grpe', 'chat']],
  ])('%j', async (args) => {
    const ctx = ctxWith(() => []);
    await expect(runVerb(args, ctx)).rejects.toThrow(/Unknown flag/);
    expect(queries).toEqual([]);
  });

  it('a value flag with nothing after it is refused', async () => {
    await expect(runVerb(['chats', '--limit'], ctxWith(() => []))).rejects.toThrow(/--limit/);
  });
});

describe('global flags around the verb (#494)', () => {
  it('--port before the verb is taken off, not read as the verb', () => {
    const parsed = parse(['db', '--port', '3005', 'schema', '--instance', 'Sandbox']);
    expect(parsed.entry.name).toBe('db schema');
    expect(parsed.args).toEqual([]);
    expect(parsed.globals.port).toBe(3005);
    expect(parsed.globals.instance).toBe('Sandbox');
  });

  it('-p after the verb is taken off too', () => {
    const parsed = parse(['db', 'characters', 'archive', 'Lorian', '-p', '3005', '--write']);
    expect(parsed.entry.name).toBe('db characters archive');
    expect(parsed.args).toEqual(['Lorian']);
    expect(parsed.flags).toEqual({ write: true });
    expect(parsed.globals.port).toBe(3005);
  });

  it('refuses a port that is not a port', () => {
    expect(() => parse(['db', '--port', 'abc', 'schema'])).toThrow(/--port/);
  });
});
