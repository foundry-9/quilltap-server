/**
 * `quilltap maintenance status` counts stale chats against the instance's own
 * window (#509).
 *
 * The server resolves "stale" from `instance_settings['dataRetention']`
 * (`staleChatDays`, 30 when unset). The CLI used a fixed 30, so with a 90-day
 * setting it reported chats idle 30 to 90 days as stale, which the server's
 * sweeps will not touch. It now reads the row with the server's
 * `staleChatDaysFromSetting`, from the core bundle.
 *
 * @jest-environment node
 */

'use strict';

const path = require('path');

// The real driver, by absolute path: jest maps the bare specifier to a mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let mockMainDb;
jest.mock('../db-helpers', () => ({
  ...jest.requireActual('../db-helpers'),
  resolveDataDirAndPassphrase: () => ({ dataDir: '/nowhere/data', passphrase: '' }),
  printDefaultInstanceHint: () => {},
  loadDbKey: async () => null,
  openMainDb: () => mockMainDb(),
  openMountIndexDb: () => {
    throw new Error('no mount index here');
  },
}));

const { invoke } = require('./helpers/invoke');

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY_MS).toISOString();

/** A main database with chats idle 5, 45 and 120 days, and the given setting row. */
function mainDb(dataRetention) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE instance_settings ("key" TEXT PRIMARY KEY, "value" TEXT);
    CREATE TABLE background_jobs (id TEXT PRIMARY KEY, status TEXT, completedAt TEXT);
    CREATE TABLE terminal_sessions (id TEXT PRIMARY KEY, exitedAt TEXT);
    CREATE TABLE chats (id TEXT PRIMARY KEY, lastMessageAt TEXT, updatedAt TEXT);
  `);
  const chat = db.prepare('INSERT INTO chats (id, lastMessageAt, updatedAt) VALUES (?, ?, ?)');
  chat.run('fresh', daysAgo(5), daysAgo(5));
  chat.run('middling', daysAgo(45), daysAgo(45));
  chat.run('old', null, daysAgo(120));
  if (dataRetention !== undefined) {
    db.prepare('INSERT INTO instance_settings ("key", "value") VALUES (?, ?)').run('dataRetention', dataRetention);
  }
  return db;
}

let stdout;

beforeEach(() => {
  stdout = [];
  jest.spyOn(console, 'log').mockImplementation((...a) => { stdout.push(a.join(' ')); });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
});
afterEach(() => jest.restoreAllMocks());

const staleLine = () => stdout.find((l) => l.startsWith('Stale chats:'));

describe('maintenance status', () => {
  it('uses a 90-day setting', async () => {
    mockMainDb = () => mainDb(JSON.stringify({ staleChatDays: 90 }));
    await invoke(['maintenance', 'status']);
    expect(staleLine()).toMatch(/^Stale chats:\s+1\s+\(no activity for 90d\)$/);
  });

  it('reports the window with the count in JSON', async () => {
    mockMainDb = () => mainDb(JSON.stringify({ staleChatDays: 90 }));
    // --json returns the record as the envelope's data and prints no text.
    const data = await invoke(['maintenance', 'status', '--json']);
    expect(data).toMatchObject({ staleChats: 1, staleChatDays: 90 });
    expect(stdout).toEqual([]);
  });

  it('uses a window shorter than the default', async () => {
    mockMainDb = () => mainDb(JSON.stringify({ staleChatDays: 3 }));
    await invoke(['maintenance', 'status']);
    expect(staleLine()).toMatch(/^Stale chats:\s+3\s+\(no activity for 3d\)$/);
  });

  it.each([
    ['no setting', undefined],
    ['an unreadable setting', 'not json'],
    ['a setting out of range', JSON.stringify({ staleChatDays: 0 })],
  ])('falls back to 30 days with %s', async (_label, row) => {
    mockMainDb = () => mainDb(row);
    await invoke(['maintenance', 'status']);
    expect(staleLine()).toMatch(/^Stale chats:\s+2\s+\(no activity for 30d\)$/);
  });
});
