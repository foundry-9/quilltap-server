/**
 * `LLMLogsRepository` against a real in-memory SQLite database standing in for
 * the LLM logs file, for the reads whose filters compare against null:
 * `findStandalone` (`$eq: null` on three columns) and the token-usage sums
 * (`$exists: true`), and for the per-profile medians. The sibling `llm-logs-repository.test.ts` mocks the
 * collection, which is how a filter that matched nothing in SQL survived (#196).
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';

jest.mock('@/lib/logger', () => {
  const mock = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(),
  };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

let mockDb: DatabaseType;
let mockDegraded = false;
jest.mock('@/lib/database/backends/sqlite/llm-logs-guard', () => ({
  requireLLMLogsDb: () => {
    if (mockDegraded) throw new Error('The LLM logs database is degraded');
    return mockDb;
  },
}));

import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';
import { LLMLogsRepository } from '@/lib/database/repositories/llm-logs.repository';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { LLMLog } from '@/lib/schemas/types';

// The jest moduleNameMapper mocks bare `better-sqlite3`; require the real
// binding by absolute path so this suite runs actual SQL.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const MESSAGE = '33333333-3333-4333-8333-333333333333';
const CHAT = '44444444-4444-4444-8444-444444444444';
const CHARACTER = '55555555-5555-4555-8555-555555555555';

type NewLog = Omit<LLMLog, 'id' | 'createdAt' | 'updatedAt'>;

function log(overrides: Partial<NewLog> = {}): NewLog {
  return {
    type: 'CHAT_MESSAGE',
    provider: 'openai',
    modelName: 'gpt-4o',
    request: { messageCount: 1, messages: [], temperature: null, maxTokens: null, toolCount: 0 },
    response: { content: 'Hello', contentLength: 5, error: null },
    usage: null,
    ...overrides,
  } as NewLog;
}

describe('LLMLogsRepository null filters (real SQLite)', () => {
  let repo: LLMLogsRepository;

  beforeEach(() => {
    mockDegraded = false;
    mockDb = new Database(':memory:');
    registerTextCodecFunction(mockDb);
    repo = new LLMLogsRepository();
  });

  afterEach(() => mockDb.close());

  it('findStandalone returns only logs tied to no message, chat or character', async () => {
    const standalone = await repo.create(log());
    await repo.create(log({ messageId: MESSAGE }));
    await repo.create(log({ chatId: CHAT }));
    await repo.create(log({ characterId: CHARACTER }));
    const found = await repo.findStandalone();

    expect(found.map(l => l.id)).toEqual([standalone.id]);
  });

  describe('token usage sums', () => {
    const RUN = '66666666-6666-4666-8666-666666666666';
    const OTHER_RUN = '77777777-7777-4777-8777-777777777777';
    const usage = (promptTokens: number, completionTokens: number) =>
      ({ promptTokens, completionTokens, totalTokens: promptTokens + completionTokens });
    const NONE = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    beforeEach(async () => {
      await repo.create(log({ usage: usage(10, 5), autonomousRunId: RUN, cacheUsage: { cacheReadInputTokens: 900 } }), { createdAt: '2026-08-01T00:00:00.000Z' });
      await repo.create(log({ usage: usage(1, 2), autonomousRunId: RUN }), { createdAt: '2026-08-02T00:00:00.000Z' });
      await repo.create(log({ usage: usage(100, 200), autonomousRunId: OTHER_RUN }), { createdAt: '2026-08-03T00:00:00.000Z' });
      await repo.create(log({ usage: usage(1000, 1) }), { createdAt: '2026-08-04T00:00:00.000Z' });
      await repo.create(log({ autonomousRunId: RUN }), { createdAt: '2026-08-04T00:00:00.000Z' });
    });

    it('covers every log that recorded usage', async () => {
      await expect(repo.getTotalTokenUsage()).resolves.toEqual(usage(1111, 208));
    });

    it('covers only autonomous runs since the boundary, the boundary included', async () => {
      await expect(repo.getAutonomousTokenUsageSince('2026-08-02T00:00:00.000Z')).resolves.toEqual(usage(101, 202));
      await expect(repo.getAutonomousTokenUsageSince('2026-09-01T00:00:00.000Z')).resolves.toEqual(NONE);
    });

    it('covers one run, with its cache reads only when asked', async () => {
      await expect(repo.getTotalTokenUsageForRun(RUN)).resolves.toEqual(usage(11, 7));
      await expect(repo.getTotalTokenUsageForRun(RUN, { includeCacheHits: true })).resolves.toEqual(usage(911, 7));
      await expect(repo.getTotalTokenUsageForRun(MESSAGE)).resolves.toEqual(NONE);
    });

    it('never reads a row out of the table to add it up', async () => {
      const read: number[] = [];
      const prepare = mockDb.prepare.bind(mockDb);
      jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
        const statement = prepare(sql);
        if (!/^\s*SELECT/i.test(sql) || !sql.includes('llm_logs')) return statement;
        const all = statement.all.bind(statement);
        statement.all = ((...args: unknown[]) => {
          const rows = all(...args);
          read.push(rows.length);
          expect(sql).not.toMatch(/SELECT \*/);
          return rows;
        }) as typeof statement.all;
        return statement;
      }) as typeof mockDb.prepare);
      await repo.getTotalTokenUsage();
      await repo.getAutonomousTokenUsageSince('2026-08-01T00:00:00.000Z');
      await repo.getTotalTokenUsageForRun(RUN);
      await repo.getUsageByModelForRun(RUN);
      expect(read).toEqual([1, 1, 1, 1]);
    });

    it('answers zero when the read fails', async () => {
      mockDb.exec('DROP TABLE llm_logs');
      await expect(repo.getTotalTokenUsage()).resolves.toEqual(NONE);
    });

    // The three sums a room's limits are checked against: an unread count is
    // not a count of zero.
    it.each([
      ['the query fails', () => { mockDb.exec('DROP TABLE llm_logs'); }],
      ['a row is malformed', () => { mockDb.prepare(`UPDATE llm_logs SET "usage" = 'not json'`).run(); }],
      ['the logs database is degraded', () => { mockDegraded = true; }],
    ])('throws from the sums that limit a room when %s', async (_label, breakIt) => {
      breakIt();
      await expect(repo.getTotalTokenUsageForRun(RUN)).rejects.toThrow();
      await expect(repo.getUsageByModelForRun(RUN)).rejects.toThrow();
      await expect(repo.getAutonomousTokenUsageSince('2026-08-01T00:00:00.000Z')).rejects.toThrow();
    });

    it('answers a malformed row with the fallback, and throws only in a strict scope', async () => {
      mockDb.prepare(`UPDATE llm_logs SET "usage" = 'not json' WHERE "autonomousRunId" = ?`).run(OTHER_RUN);
      await expect(repo.count({})).resolves.toBe(5);
      await expect(repo.getTotalTokenUsage()).resolves.toEqual(NONE);
      await expect(repo.getStatsByProfile('providerModel')).resolves.toEqual([]);
      await expect(withStrictRepositoryFailures(() => repo.getTotalTokenUsage())).rejects.toThrow('malformed JSON');
      await expect(withStrictRepositoryFailures(() => repo.getStatsByProfile('providerModel'))).rejects.toThrow();
    });

    it('covers one run by model, capping each row\'s cache writes at its own prompt', async () => {
      const PRICED = '88888888-8888-4888-8888-888888888888';
      const run = (overrides: Partial<NewLog>) => repo.create(log({ autonomousRunId: PRICED, ...overrides }));
      // More written to the cache than the prompt count: 100 are writes, none are uncached.
      await run({ usage: usage(100, 10), cacheUsage: { cacheCreationInputTokens: 500, cacheReadInputTokens: 7 } });
      // The same model with room to spare. A cap on the totals would take this row's prompt too.
      await run({ usage: usage(1000, 20), cacheUsage: { cacheCreationInputTokens: 200 } });
      await run({ usage: usage(30, 3) });
      await run({ usage: null });
      await run({ provider: 'anthropic', modelName: 'claude-x', usage: usage(50, 5), cacheUsage: { cacheReadInputTokens: 40 } });

      await expect(repo.getUsageByModelForRun(PRICED)).resolves.toEqual([
        { provider: 'anthropic', modelName: 'claude-x', promptTokens: 50, completionTokens: 5, cacheReadTokens: 40, cacheWriteTokens: 0 },
        { provider: 'openai', modelName: 'gpt-4o', promptTokens: 830, completionTokens: 33, cacheReadTokens: 7, cacheWriteTokens: 300 },
      ]);
      await expect(repo.getUsageByModelForRun(MESSAGE)).resolves.toEqual([]);
    });
  });

  describe('median durations', () => {
    const PROFILE = '99999999-9999-4999-8999-999999999999';
    const timed = async (durations: Array<number | null>, overrides: Partial<NewLog> = {}) => {
      for (const durationMs of durations) await repo.create(log({ connectionProfileId: PROFILE, durationMs, ...overrides }));
    };

    it('gives each model of one profile its own median', async () => {
      await timed([1000, 1000], { modelName: 'old-model' });
      await timed([9000, 9000, 9000], { modelName: 'new-model' });

      const medians = await repo.getMedianDurationByProfile('connectionProfileId');
      expect(medians).toHaveLength(2);
      expect(medians).toEqual(expect.arrayContaining([
        { key: PROFILE, provider: 'openai', modelName: 'old-model', medianDurationMs: 1000 },
        { key: PROFILE, provider: 'openai', modelName: 'new-model', medianDurationMs: 9000 },
      ]));
    });

    it('takes the middle of an even count, and leaves out calls that were not timed', async () => {
      await timed([null, 0, 100, 200, 400, 9000]);
      const [row] = await repo.getMedianDurationByProfile('connectionProfileId');
      expect(row.medianDurationMs).toBe(300);
    });

    it('covers only the types it is given', async () => {
      await timed([500], { type: 'IMAGE_GENERATION' });
      await timed([8000, 8000]);
      const [row] = await repo.getMedianDurationByProfile('providerModel', { type: ['IMAGE_GENERATION'] });
      expect(row).toEqual({ key: 'openai/gpt-4o', provider: 'openai', modelName: 'gpt-4o', medianDurationMs: 500 });
    });
  });
});
