/**
 * anchor-fictional-clock-base-v1 (#754): a fictional clock that had stood at
 * its base instant is anchored at the time of the migration, so the story
 * resumes from the instant it was showing instead of jumping by the chat's
 * age.
 *
 * Guards: migrations/scripts/anchor-fictional-clock-base.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
  };
});

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

import { anchorFictionalClockBaseMigration as migration } from '../../../migrations/scripts/anchor-fictional-clock-base';
import { calculateTimestampAt } from '@/lib/chat/timestamp-utils';

const BASE = '1923-06-01T09:00:00.000Z';
const CREATED_MONTHS_AGO = '2026-03-01T00:00:00.000Z';
const NOW = new Date('2026-12-17T12:00:00.000Z');

let db: any;

function seedChat(id: string, config: Record<string, unknown> | null) {
  db.prepare('INSERT INTO chats (id, createdAt, timestampConfig) VALUES (?, ?, ?)')
    .run(id, CREATED_MONTHS_AGO, config === null ? null : JSON.stringify(config));
}

function configOf(id: string): Record<string, unknown> {
  return JSON.parse((db.prepare('SELECT timestampConfig AS c FROM chats WHERE id = ?').get(id) as { c: string }).c);
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  db = new Database(':memory:');
  db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY, createdAt TEXT, timestampConfig TEXT)');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  jest.useRealTimers();
  db.close();
});

describe('anchor-fictional-clock-base-v1', () => {
  it('anchors a frozen clock at the time of the migration, not at the chat\'s creation', async () => {
    seedChat('frozen', { mode: 'START_ONLY', useFictionalTime: true, fictionalBaseTimestamp: BASE, custom: 'kept' });

    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(configOf('frozen')).toEqual({
      mode: 'START_ONLY',
      useFictionalTime: true,
      fictionalBaseTimestamp: BASE,
      fictionalBaseRealTime: NOW.toISOString(),
      custom: 'kept',
    });
    expect(await migration.shouldRun()).toBe(false);
  });

  it('a chat created months ago resumes at its base instant on the next turn', async () => {
    seedChat('frozen', { mode: 'EVERY_MESSAGE', format: 'ISO8601', useFictionalTime: true, fictionalBaseTimestamp: BASE });
    await migration.run();

    const config = configOf('frozen') as never;
    // The turn right after the upgrade: the story has not moved.
    expect(calculateTimestampAt(NOW, config).isoValue).toBe(BASE);
    // An hour later the story is an hour on, not months.
    const hourLater = new Date(NOW.getTime() + 60 * 60 * 1000);
    expect(calculateTimestampAt(hourLater, config).isoValue).toBe('1923-06-01T10:00:00.000Z');
  });

  it('leaves a real-time chat, an anchored chat and an unreadable config alone', async () => {
    const anchored = { useFictionalTime: true, fictionalBaseTimestamp: BASE, fictionalBaseRealTime: CREATED_MONTHS_AGO };
    seedChat('real', { useFictionalTime: false });
    seedChat('anchored', anchored);
    seedChat('none', null);
    db.prepare('INSERT INTO chats (id, createdAt, timestampConfig) VALUES (?, ?, ?)')
      .run('broken', CREATED_MONTHS_AGO, '{"useFictionalTime":true');

    expect(await migration.shouldRun()).toBe(false);
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
    expect(configOf('anchored')).toEqual(anchored);
    expect(configOf('real')).toEqual({ useFictionalTime: false });
  });

  it('runs on a chats table that has no createdAt column', async () => {
    db.exec('DROP TABLE chats; CREATE TABLE chats (id TEXT PRIMARY KEY, timestampConfig TEXT)');
    db.prepare('INSERT INTO chats VALUES (?, ?)').run('frozen', JSON.stringify({ useFictionalTime: true, fictionalBaseTimestamp: BASE }));

    expect(await migration.shouldRun()).toBe(true);
    expect((await migration.run()).itemsAffected).toBe(1);
  });
});
