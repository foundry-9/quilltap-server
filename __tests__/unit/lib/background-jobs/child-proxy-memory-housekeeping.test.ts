/**
 * Memory writes across the job-child boundary
 * (memory-recall-and-housekeeping-fixes F1 / F8).
 *
 * In the forked child every repository write is buffered and returns a
 * placeholder (`undefined` for anything but create/upsert). Two consequences
 * this test pins through the real proxy:
 *
 * - F8: the batch delete used to sum `bulkDelete`'s return, so a child sweep
 *   reported NaN (`deleted: null` in the log). `retireMemories` (the one
 *   deletion since memory refactor Phase B) counts the ids it resolved, and
 *   the buffered `bulkDeleteUnsafe` carries exactly those ids for the parent
 *   to apply.
 * - F1: absorbing a near-duplicate buffers one reinforcement patch and hands
 *   the caller the patched row rather than a false "update failed".
 *
 * - Bug 182: two jobs absorbing the same row from the same snapshot both
 *   count once the parent replays their buffered increments against a real
 *   SQLite row.
 *
 * That the parent then applies the batch (and `SELECT count(*)` matches the
 * logged totalAfter) is the dispatcher's existing apply path; see the manual
 * check in the spec's F8 notes.
 */

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/database/manager', () => ({
  __esModule: true,
  rawQuery: jest.fn(),
  registerBlobColumns: jest.fn(),
  getDatabase: jest.fn(),
  getDatabaseAsync: jest.fn(),
  initializeDatabase: jest.fn(),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}));

jest.mock('@/lib/logger', () => {
  const mock = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(),
  };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  }),
}));

// `memoryIndex.remove` touches the cache only when it is loaded; here it is not.
jest.mock('@/lib/embedding/vector-store', () => ({
  getVectorStoreManager: () => ({
    getLoadedStore: jest.fn(async () => undefined),
    unloadStore: jest.fn(),
  }),
}));

jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  EmbeddingError: class extends Error {},
}));

// In the child runtime `@/lib/repositories/factory` returns the child proxy.
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () =>
    require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy(),
}));

jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));

import { getRepositories as mockedRealRepositories } from '@/lib/database/repositories';
import { rawQuery } from '@/lib/database/manager';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { retireMemories } from '@/lib/memory/retire';
import type { Memory } from '@/lib/schemas/types';
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';
import { calculateReinforcedImportance } from '@/lib/memory/scoring/reinforced-importance';
import path from 'path';

const { getRawDatabase } = jest.requireMock('@/lib/database/backends/sqlite/client') as { getRawDatabase: jest.Mock };
// Real binding by absolute root path — a bare require resolves to the mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const mockedRepoSource = mockedRealRepositories as jest.MockedFunction<typeof mockedRealRepositories>;
const mockedRawQuery = rawQuery as jest.MockedFunction<typeof rawQuery>;

/**
 * Count one more observation of a row from the job child, as any child-side
 * writer (consolidation, the fold passes) does: a buffered delta, never an
 * absolute count. Admission itself counts in the parent since Phase C.
 */
async function countObservation(memory: Memory) {
  return getChildRepositoriesProxy().memories.incrementReinforcement(
    memory.characterId,
    memory.id,
    new Date().toISOString(),
    1,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  process.env.QUILLTAP_JOB_CHILD = '1';
});

afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

describe('child proxy — memory housekeeping writes', () => {
  it('F8: a buffered batch delete reports the resolved count, never NaN', async () => {
    const realBulkDelete = jest.fn();
    mockedRepoSource.mockReturnValue({
      memories: {
        bulkDeleteUnsafe: realBulkDelete,
        updateForCharacter: jest.fn(),
        removeRelatedMemoryIdsEverywhere: jest.fn(),
        // The digest scrub's reads: nothing to scrub.
        findDigestsContainingMembers: jest.fn(async () => []),
        findIdsSupersededByAny: jest.fn(async () => []),
      },
    } as never);
    mockedRawQuery.mockImplementation((async (sql: string) => {
      return [
        { id: 'm-1', characterId: 'char-1' },
        { id: 'm-2', characterId: 'char-1' },
      ];
    }) as never);

    let deleted = -1;
    const writes = await runWithJobScope('job-sweep', async () => {
      const report = await retireMemories(['m-1', 'm-2', 'already-gone'], { reason: 'retention' });
      deleted = report.retired;
      return flushPendingWrites();
    });

    expect(deleted).toBe(2);
    expect(Number.isNaN(deleted)).toBe(false);
    // The child never touches the real repository — the parent applies it.
    expect(realBulkDelete).not.toHaveBeenCalled();
    const bulk = writes.filter(w => w.method === 'memories.bulkDeleteUnsafe');
    expect(bulk).toHaveLength(1);
    expect(bulk[0].args).toEqual(['char-1', ['m-1', 'm-2']]);
  });

  it('a retirement in a job that rewrites a large neighbour set is warned about when the parent applies the scrub', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE "memories" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT NOT NULL,
      "relatedMemoryIds" TEXT DEFAULT '[]', "updatedAt" TEXT NOT NULL)`);
    const insert = db.prepare(`INSERT INTO "memories" VALUES (?, 'char-1', ?, 'x')`);
    // 200 rows name m-1; one fewer names m-2.
    for (let i = 0; i < 200; i++) insert.run(`n-${i}`, JSON.stringify(i === 0 ? ['m-1'] : ['m-1', 'm-2']));
    getRawDatabase.mockReturnValue(db);
    const repo = new MemoriesRepository();
    const retireInJob = (id: string) => runWithJobScope(`job-${id}`, async () => {
      mockedRepoSource.mockReturnValue({
        memories: {
          bulkDeleteUnsafe: jest.fn(),
          removeRelatedMemoryIdsEverywhere: jest.fn(),
          findDigestsContainingMembers: jest.fn(async () => []),
          findIdsSupersededByAny: jest.fn(async () => []),
        },
      } as never);
      mockedRawQuery.mockImplementation((async () => [{ id, characterId: 'char-1' }]) as never);
      await retireMemories([id], { reason: 'retention' });
      return flushPendingWrites();
    });
    const scrubs = [...await retireInJob('m-2'), ...await retireInJob('m-1')]
      .filter(w => w.method === 'memories.removeRelatedMemoryIdsEverywhere');
    expect(scrubs.map(w => w.args)).toEqual([[['m-2']], [['m-1']]]);

    // The parent applies each buffered scrub; only there is the count known.
    delete process.env.QUILLTAP_JOB_CHILD;
    const { warn } = jest.requireMock('@/lib/logger').logger as { warn: jest.Mock };
    warn.mockClear();
    await expect(repo.removeRelatedMemoryIdsEverywhere(scrubs[0].args[0] as string[])).resolves.toBe(199);
    expect(warn).not.toHaveBeenCalled();
    await expect(repo.removeRelatedMemoryIdsEverywhere(scrubs[1].args[0] as string[])).resolves.toBe(200);
    expect(warn.mock.calls).toEqual([
      ['Deleting memories rewrote an unusually large neighbour set', { ids: 1, changed: 200 }],
    ]);
    db.close();
  });

  it('bug 182: a reinforcement in the child buffers one atomic increment, never an absolute count', async () => {
    const realUpdate = jest.fn();
    const realIncrement = jest.fn();
    mockedRepoSource.mockReturnValue({
      memories: { updateForCharacter: realUpdate, incrementReinforcement: realIncrement },
    } as never);

    const existing = {
      id: 'm-1',
      characterId: 'char-1',
      content: 'Friday keeps the ledger.',
      summary: 'Ledger',
      importance: 0.5,
      reinforcementCount: 2,
    } as unknown as Memory;

    const writes = await runWithJobScope('job-extract', async () => {
      await countObservation(existing);
      return flushPendingWrites();
    });

    expect(realUpdate).not.toHaveBeenCalled();
    expect(realIncrement).not.toHaveBeenCalled();
    // The buffered payload says "increment", not "set to 3": the parent counts
    // against the committed row, so two jobs' absorbs both land (bug 182).
    expect(writes.filter(w => w.method === 'memories.updateForCharacter')).toHaveLength(0);
    const increments = writes.filter(w => w.method === 'memories.incrementReinforcement');
    expect(increments).toHaveLength(1);
    expect(increments[0].args[0]).toBe('char-1');
    expect(increments[0].args[1]).toBe('m-1');
    expect(typeof increments[0].args[2]).toBe('string');
    expect(increments[0].args[3]).toBe(1);
  });

  it('bug 182: two jobs reinforcing one row from the same snapshot both count after the parent replays them', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE "memories" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT NOT NULL, "importance" REAL DEFAULT 0.5,
      "reinforcementCount" INTEGER DEFAULT 1, "lastReinforcedAt" TEXT DEFAULT NULL,
      "reinforcedImportance" REAL DEFAULT 0.5, "updatedAt" TEXT NOT NULL)`);
    db.prepare(`INSERT INTO "memories" VALUES ('m-1', 'char-1', 0.5, 2, NULL, 0.5, 'x')`).run();
    getRawDatabase.mockReturnValue(db);
    const repo = new MemoriesRepository();
    mockedRepoSource.mockReturnValue({ memories: repo } as never);

    // Both jobs read the same snapshot: count 2.
    const snapshot = {
      id: 'm-1', characterId: 'char-1', content: 'Friday keeps the ledger.',
      summary: 'Ledger', importance: 0.5, reinforcementCount: 2,
    } as unknown as Memory;
    const jobA = await runWithJobScope('job-a', async () => {
      await countObservation(snapshot);
      return flushPendingWrites();
    });
    const jobB = await runWithJobScope('job-b', async () => {
      await countObservation(snapshot);
      return flushPendingWrites();
    });

    // The parent replays each batch by method name on its RW connection.
    delete process.env.QUILLTAP_JOB_CHILD;
    for (const write of [...jobA, ...jobB]) {
      const method = write.method.split('.')[1] as 'incrementReinforcement';
      await (repo[method] as (...a: unknown[]) => Promise<unknown>)(...write.args);
    }

    const row = db.prepare(`SELECT * FROM "memories" WHERE "id" = 'm-1'`).get();
    expect(row.reinforcementCount).toBe(4);
    expect(row.reinforcedImportance).toBeCloseTo(calculateReinforcedImportance(0.5, 4));
    expect(typeof row.lastReinforcedAt).toBe('string');
    db.close();
  });

  it('bug 182: incrementReinforcement refuses a row belonging to another character', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE "memories" (
      "id" TEXT PRIMARY KEY, "characterId" TEXT NOT NULL, "importance" REAL DEFAULT 0.5,
      "reinforcementCount" INTEGER DEFAULT 1, "lastReinforcedAt" TEXT DEFAULT NULL,
      "reinforcedImportance" REAL DEFAULT 0.5, "updatedAt" TEXT NOT NULL)`);
    db.prepare(`INSERT INTO "memories" VALUES ('m-1', 'char-1', 0.5, NULL, NULL, 0.5, 'x')`).run();
    getRawDatabase.mockReturnValue(db);
    delete process.env.QUILLTAP_JOB_CHILD;
    const repo = new MemoriesRepository();

    expect(await repo.incrementReinforcement('char-2', 'm-1', 'now')).toBeNull();
    // A NULL count reads as the schema default of 1.
    expect(await repo.incrementReinforcement('char-1', 'm-1', 'now')).toEqual({
      reinforcementCount: 2,
      reinforcedImportance: calculateReinforcedImportance(0.5, 2),
      lastReinforcedAt: 'now',
    });
    db.close();
  });
});
