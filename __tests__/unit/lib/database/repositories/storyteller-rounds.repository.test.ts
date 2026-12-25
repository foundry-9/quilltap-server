/**
 * StorytellerRoundsRepository.markRunning claims only an open round (#939),
 * against a real in-memory SQLite database.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    registerBlobColumns: jest.fn(),
    rawQuery: jest.fn(),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, [], []);
      },
    })),
  };
});

import { StorytellerRoundsRepository } from '@/lib/database/repositories/storyteller-rounds.repository';
import type { StorytellerSelection } from '@/lib/schemas/storyteller.types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const selectionOf = (participantId: string): StorytellerSelection => ({
  participantIds: [participantId],
  order: 'sequential',
  chosenAt: '2026-12-01T00:00:00.000Z',
  names: [participantId.toUpperCase()],
});

describe('StorytellerRoundsRepository.markRunning', () => {
  let repo: StorytellerRoundsRepository;

  beforeEach(() => {
    mockDb = new Database(':memory:');
    mockSchemas.clear();
    repo = new StorytellerRoundsRepository();
  });

  afterEach(() => {
    mockDb.close();
  });

  const openRound = () =>
    repo.create({
      chatId: 'chat-1',
      triggerMessageId: 'message-1',
      status: 'open',
      bids: [],
      selection: null,
      closedReason: null,
      closedAt: null,
    });

  it('claims an open round with the selection', async () => {
    const { id } = await openRound();
    expect(await repo.markRunning(id, selectionOf('a'))).toMatchObject({ id, status: 'running' });
    expect(await repo.findById(id)).toMatchObject({ status: 'running', selection: selectionOf('a') });
  });

  it('refuses a round already running and keeps its selection', async () => {
    const { id } = await openRound();
    await repo.markRunning(id, selectionOf('a'));
    const before = await repo.findById(id);

    expect(await repo.markRunning(id, selectionOf('b'))).toBeNull();
    expect(await repo.findById(id)).toEqual(before);
  });

  it('refuses a closed round and does not reopen it', async () => {
    const { id } = await openRound();
    await repo.markClosed(id, 'let-lie');
    const before = await repo.findById(id);

    expect(await repo.markRunning(id, selectionOf('a'))).toBeNull();
    expect(await repo.findById(id)).toEqual(before);
  });

  it('refuses a round that is gone', async () => {
    expect(await repo.markRunning('no-such-round', selectionOf('a'))).toBeNull();
  });
});
