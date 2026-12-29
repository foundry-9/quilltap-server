/**
 * A maintenance run reads a character's memories once and works from that copy
 * for minutes. What it then archives or deletes is decided again on the rows as
 * they stand, in the server, at the moment of the write (L079, L080).
 *
 * A real instance. Each case runs the way a job does, behind the real child
 * proxy with its calls joined to the real dispatcher and its batch applied at
 * the end, and the way a run in the server does.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
jest.unmock('@/lib/embedding/vector-store');

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import type { ChildHostRpcRequestMessage, ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { updateMemory } from '@/lib/memory/admission';
import { memoryIndex } from '@/lib/memory/index-store';
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache';
import { demoteUnderCap, demoteUnderCapOnHost, retireExpiredOnHost } from '@/lib/memory/maintenance/apply-tiers';
import { MaintenanceCorpus } from '@/lib/memory/maintenance/corpus';
import { isDemotable } from '@/lib/memory/maintenance/demote';
import { runMaintenance } from '@/lib/memory/maintenance/run';
import type { MaintenancePhase, MaintenanceReport } from '@/lib/memory/maintenance/types';
import { provideParentCaller } from '@/lib/process/parent-call';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { setMemoryConsolidationSettings } from '@/lib/instance-settings';
import type { Memory } from '@/lib/schemas/types';

/** Run `work` as the one process or the other, one piece at a time; the suite is the server outside it. */
async function inProcess<T>(where: 'server' | 'child', work: () => Promise<T>): Promise<T> {
  const was = process.env.QUILLTAP_JOB_CHILD;
  const become = (value: string | undefined) => {
    if (value === undefined) delete process.env.QUILLTAP_JOB_CHILD;
    else process.env.QUILLTAP_JOB_CHILD = value;
    _resetRepositoriesForTesting();
  };
  become(where === 'child' ? '1' : undefined);
  try {
    return await work();
  } finally {
    become(was);
  }
}

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

let instance: RealInstance | undefined;
let holder: string;
const repos = () => getRepositories();

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('maintenance-tiers', { template: true });
  await setMemoryConsolidationSettings({ coldRetentionDays: 30 } as never);
  provideParentCaller((method, ...args) => inProcess('server', async () => {
    const answer = await dispatchHostRpcUnsafe({
      type: 'host-rpc', requestId: 'r', method: method as ChildHostRpcRequestMessage['method'], args: structuredClone(args),
    });
    if (!answer.ok) throw new Error(answer.error?.message);
    return structuredClone(answer.result);
  }));
}, 240_000);
afterAll(async () => {
  provideParentCaller(null);
  await instance?.stop();
});
beforeEach(async () => {
  holder = (await repos().characters.create({ name: 'Ottoline Marsh' } as never)).id;
});
afterEach(() => { jest.restoreAllMocks(); });

const memory = async (content: string, more: Partial<Memory> = {}): Promise<string> => (await repos().memories.create({
  characterId: holder, aboutCharacterId: null, content, summary: content, keywords: [], tags: [],
  importance: 0.5, reinforcedImportance: 0.5, reinforcementCount: 1, source: 'AUTO', relatedMemoryIds: [], ...more,
} as never, { createdAt: daysAgo(90), updatedAt: daysAgo(90) } as never)).id;
/** A memory that went cold when a newer one overtook it. */
const overtaken = (content: string, days: number, by: string) =>
  memory(content, { tier: 'cold', supersededById: by, supersededAt: daysAgo(days) });

interface Row { tier: string; keystone: number; supersededById: string | null }
const row = (id: string) => getRawDatabase()!
  .prepare('SELECT tier, keystone, supersededById FROM memories WHERE id = ?').get(id) as Row | undefined;
const tier = (id: string) => row(id)?.tier ?? 'gone';

/** What happens in the server once the run has read the memories. */
function onceRead(change: () => Promise<unknown>): void {
  const load = MaintenanceCorpus.load.bind(MaintenanceCorpus);
  jest.spyOn(MaintenanceCorpus, 'load').mockImplementationOnce(async (characterId) => {
    const corpus = await load(characterId);
    await inProcess('server', change);
    return corpus;
  });
}

const run = (phase: MaintenancePhase, cap?: number) => runMaintenance({
  characterId: holder, reason: 'manual', phases: [phase], ...(cap === undefined ? {} : { settings: { cap } }),
} as never);

/** The run as a job: in the child, and then its batch. */
async function asJob(phase: MaintenancePhase, cap?: number): Promise<MaintenanceReport> {
  let writes: ChildWritePayload[] = [];
  const report = await inProcess('child', () => runWithJobScope('job-1', async () => {
    const done = await run(phase, cap);
    writes = structuredClone(await flushPendingWrites());
    return done;
  }, 'MEMORY_MAINTENANCE'));
  if (writes.length > 0) await inProcess('server', () => applyWritesUnsafe('job-1', writes, 'MEMORY_MAINTENANCE'));
  return report;
}

describe.each([['a job', asJob], ['a run in the server', run]] as const)('%s', (_name, maintain) => {
  describe('L079: archiving what is over the cap', () => {
    it('leaves a memory hot that was made a keystone since the run read it', async () => {
      const marked = await memory('Keeps the spare key under the third stone.', { importance: 0.1, reinforcedImportance: 0.1 });
      const weak = await memory('Had soup on the ferry.', { importance: 0.2, reinforcedImportance: 0.2 });
      await memory('Holds the harbour lease.', { importance: 0.9, reinforcedImportance: 0.9 });
      onceRead(async () => expect(await updateMemory(holder, marked, { keystone: true }, { userId: SINGLE_USER_ID })).toMatchObject({ ok: true }));

      const report = await maintain('demote', 1);

      expect(row(marked)).toMatchObject({ tier: 'hot', keystone: 1 });
      expect(tier(weak)).toBe('cold');
      expect(report.demote).toMatchObject({ excess: 2, demoted: 1, demotedIds: [weak] });
    });

    it('leaves a memory hot that was counted again since, though the line it was heard in is older than the run', async () => {
      const heardAgain = await memory('Is afraid of geese.', { importance: 0.1, reinforcedImportance: 0.1 });
      const weak = await memory('Had soup on the ferry.', { importance: 0.2, reinforcedImportance: 0.2 });
      await memory('Holds the harbour lease.', { importance: 0.9, reinforcedImportance: 0.9 });
      onceRead(() => repos().memories.incrementReinforcement(holder, heardAgain, daysAgo(2)));

      const report = await maintain('demote', 1);

      expect(tier(heardAgain)).toBe('hot');
      expect(tier(weak)).toBe('cold');
      expect(report.demote!.demotedIds).toEqual([weak]);
    });
  });

  describe('L080: deleting what was overtaken long ago', () => {
    it('keeps a memory promoted back to hot since the run read it, and deletes one that is still expired', async () => {
      const newer = await memory('Lives in the lighthouse now.');
      const wanted = await overtaken('Lives above the chandlery.', 60, newer);
      const expired = await overtaken('Rents a room by the quay.', 60, newer);
      const recent = await overtaken('Is looking for a house.', 3, newer);
      onceRead(() => memoryIndex.setTier(holder, [wanted], 'hot', { supersededById: null }));

      const report = await maintain('retire');

      expect([wanted, expired, recent, newer].map(tier)).toEqual(['hot', 'gone', 'cold', 'hot']);
      expect(report.retire).toEqual({ retentionDays: 30, retired: 1, retiredIds: [expired] });
    });

    it('keeps an archived memory whose digest was deleted since: nothing else says it any more', async () => {
      const digest = await memory('Has always lived by the water.', { source: 'CONSOLIDATED' });
      const member = await overtaken('Lives above the chandlery.', 60, digest);
      onceRead(() => memoryIndex.setTier(holder, [member], 'cold', { supersededById: null }));

      expect((await maintain('retire')).retire!.retired).toBe(0);
      expect(row(member)).toMatchObject({ tier: 'cold', supersededById: null });
    });
  });

  it.each([
    ['L079', 'demote', () => memory('Had soup on the ferry.')],
    ['L080', 'retire', async () => overtaken('Rents a room by the quay.', 60, await memory('Lives in the lighthouse now.'))],
  ] as const)('%s: fails, and does not report a %s that could not be made', async (_id, phase, make) => {
    const id = await make();
    let mend = () => {};
    onceRead(async () => { mend = instance!.breakTable('memories'); });
    const before = phase === 'demote' ? 'hot' : 'cold';
    try {
      await expect(maintain(phase, 0)).rejects.toThrow();
    } finally {
      mend();
    }
    expect(tier(id)).toBe(before);
  });
});

describe('the rule at the write', () => {
  it('is the one that plans: every kind of row goes, or stays, by isDemotable', async () => {
    const kinds = (['hot', 'cold'] as const).flatMap((at) => (['AUTO', 'MANUAL', 'CONSOLIDATED'] as const)
      .flatMap((source) => [false, true].map((keystone) => ({ tier: at, source, keystone }))));
    const ids = await Promise.all(kinds.map((kind, i) => memory(`Note ${i}.`, kind)));
    const untiered = await memory('Written before there were tiers.');
    getRawDatabase()!.prepare('UPDATE memories SET tier = NULL, reinforcementCount = NULL WHERE id = ?').run(untiered);
    const may = ids.filter((_, i) => isDemotable(kinds[i] as Memory));
    expect(may).toHaveLength(1);

    const moved = await demoteUnderCap({
      characterId: holder, rows: [...ids, untiered, 'no-such-row'].map((id) => ({ id, reinforcementCount: 1 })),
    });

    expect(moved).toEqual([...may, untiered]);
  });

  it('moves only the character\'s own rows, and takes many at once', async () => {
    const other = await memory('Mends nets.');
    holder = (await repos().characters.create({ name: 'Barnaby Finch' } as never)).id;
    const mine = await memory('Winds the tower clock.');
    const rows = [...Array.from({ length: 40_000 }, (_, i) => `gone-${i}`), other, mine].map((id) => ({ id, reinforcementCount: 1 }));
    expect(await demoteUnderCap({ characterId: holder, rows })).toEqual([mine]);
    expect(tier(other)).toBe('hot');
    expect(await demoteUnderCap({ characterId: holder, rows: [] })).toEqual([]);
  });

  it('takes the moved rows, and no others, out of the hot index, and tells the child to drop its copy', async () => {
    const vector = new Float32Array([1, 0, 0]);
    const goes = await memory('Had soup on the ferry.', { embedding: vector } as never);
    const stays = await memory('Is afraid of geese.', { embedding: vector, keystone: true } as never);
    const hot = async () => (await memoryIndex.search(holder, vector, { limit: 5, hotOnly: true })).map((hit) => hit.id).sort();
    expect(await hot()).toEqual([goes, stays].sort());
    const told: string[] = [];
    setMemoryIndexChildListener((id) => told.push(id));
    try {
      await demoteUnderCap({ characterId: holder, rows: [goes, stays].map((id) => ({ id, reinforcementCount: 1 })) });
      expect(told).toEqual([holder]);
      await demoteUnderCap({ characterId: holder, rows: [{ id: stays, reinforcementCount: 1 }] });
      expect(told).toEqual([holder]);
    } finally {
      setMemoryIndexChildListener(null);
    }
    expect(await hot()).toEqual([stays]);
  });

  it('is asked in the server only', async () => {
    const rows = [{ id: 'm', reinforcementCount: 1 }];
    await inProcess('child', async () => {
      await expect(demoteUnderCapOnHost({ characterId: holder, rows })).rejects.toThrow(/parent/);
      await expect(retireExpiredOnHost({ characterId: holder, rows, retentionDays: 1, plannedAt: daysAgo(0) })).rejects.toThrow(/parent/);
    });
  });
});
