/**
 * StorytellerRoundsRepository against a real in-memory SQLite database:
 * markRunning claims only an open round (#939), and a round opened by a post
 * with no text reads back like any other (#1071).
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
import type { StorytellerBid, StorytellerSelection } from '@/lib/schemas/storyteller.types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const selectionOf = (participantId: string): StorytellerSelection => ({
  participantIds: [participantId],
  order: 'sequential',
  chosenAt: '2026-12-01T00:00:00.000Z',
  names: [participantId.toUpperCase()],
});

let repo: StorytellerRoundsRepository;

beforeEach(() => {
  mockDb = new Database(':memory:');
  mockSchemas.clear();
  repo = new StorytellerRoundsRepository();
});

afterEach(() => {
  mockDb.close();
});

describe('StorytellerRoundsRepository.markRunning', () => {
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

describe('a round opened by a post with no text (#1071)', () => {
  const EARLY = '2026-12-01T00:00:00.000Z';
  const LATE = '2026-12-01T01:00:00.000Z';

  const wordlessRound = (createdAt = EARLY) =>
    repo.create(
      {
        chatId: 'chat-1',
        triggerMessageId: null,
        status: 'open',
        bids: [],
        selection: null,
        closedReason: null,
        closedAt: null,
      },
      { createdAt }
    );

  const bid: StorytellerBid = {
    participantId: 'a',
    characterId: 'char-a',
    characterName: 'A',
    status: 'bid',
    statedTier: 'simple',
    tier: 'simple',
    tierRaised: false,
    tools: [],
    plan: 'Answers.',
    reason: null,
    talkativeness: 0.5,
    silent: false,
    askedAt: EARLY,
    answeredAt: EARLY,
  };

  it('reads back, by id and as the active and latest round', async () => {
    const { id } = await wordlessRound();
    expect(await repo.findById(id)).toMatchObject({ id, status: 'open' });
    expect(await repo.findActiveForChat('chat-1')).toMatchObject({ id });
    expect(await repo.findLatestForChat('chat-1')).toMatchObject({ id });
  });

  it('keeps its bids, can be claimed for a run, and closes', async () => {
    const { id } = await wordlessRound();
    await repo.recordBid(id, bid);
    expect((await repo.findById(id))?.bids).toEqual([bid]);

    expect(await repo.markRunning(id, selectionOf('a'))).toMatchObject({ status: 'running' });
    expect(await repo.findActiveForChat('chat-1')).toMatchObject({ id, status: 'running' });

    await repo.markClosed(id, 'ran');
    expect(await repo.findById(id)).toMatchObject({ status: 'closed', closedReason: 'ran', bids: [] });
    expect(await repo.findActiveForChat('chat-1')).toBeNull();
  });

  it('is not the active round once a later round has come and gone, but is still found to be closed', async () => {
    const stranded = await wordlessRound(EARLY);
    const later = await wordlessRound(LATE);
    await repo.markClosed(later.id, 'ran');

    expect(await repo.findActiveForChat('chat-1')).toBeNull();
    expect(await repo.findLatestForChat('chat-1')).toMatchObject({ id: later.id });
    expect((await repo.findUnclosedForChat('chat-1')).map((round) => round.id)).toEqual([stranded.id]);
  });

  it('finds every unclosed round, newest first', async () => {
    const early = await wordlessRound(EARLY);
    const late = await wordlessRound(LATE);
    expect((await repo.findUnclosedForChat('chat-1')).map((round) => round.id)).toEqual([late.id, early.id]);
    expect(await repo.findActiveForChat('chat-1')).toMatchObject({ id: late.id });
    expect(await repo.findUnclosedForChat('chat-2')).toEqual([]);
  });
});
