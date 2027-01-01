/**
 * An embedding job writes a memory's vector in the server, at once, and its
 * status says "embedded" only when that vector landed (L081, refactor 5.1
 * S4.P22).
 *
 * A real instance. The handler runs the way a job does, behind the real child
 * proxy with its calls joined to the real dispatcher, and its batch is applied
 * at the end, or not at all when the job failed. Only the provider is a
 * stand-in.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
jest.unmock('@/lib/embedding/vector-store');
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}));
// No provider plugin is loaded here to say whether its profiles need a key.
jest.mock('@/lib/embedding/profile-key', () => ({
  ...jest.requireActual('@/lib/embedding/profile-key'),
  embeddingProfileLacksKey: jest.fn(async () => false),
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleEmbeddingGenerate } from '@/lib/background-jobs/handlers/embedding-generate';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import type { ChildHostRpcRequestMessage, ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { JobNoLongerClaimedError } from '@/lib/background-jobs/job-claim';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { withConnectionTurn } from '@/lib/database/connection-turn';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { memoryIndex } from '@/lib/memory/index-store';
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache';
import { retireMemories } from '@/lib/memory/retire';
import { provideParentCaller } from '@/lib/process/parent-call';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob, Memory } from '@/lib/schemas/types';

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

/** As sent over the channel. A clone's typed array is of Node's realm, which Jest's `instanceof` does not know. */
function sent<T>(value: T): T {
  const mend = (v: unknown): unknown => {
    if (ArrayBuffer.isView(v)) return new Float32Array(v as Float32Array);
    if (Array.isArray(v)) return v.map(mend);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mend(x)]));
    return v;
  };
  return mend(structuredClone(value)) as T;
}

const OLD = new Float32Array([1, 0]);
const MADE = new Float32Array([0, 1]);
const EDITED = new Float32Array([-1, 0]);

let instance: RealInstance | undefined;
let holder: string;
let profileId: string;
/** What happens in the server between the job's read and its write. */
let meanwhile: () => Promise<unknown>;
/** Stands in for the check of the job's claim. */
let mayCall: () => void;
const repos = () => getRepositories();

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('memory-vector', { template: true });
  provideParentCaller((method, ...args) => inProcess('server', async () => {
    mayCall();
    const answer = await dispatchHostRpcUnsafe({
      type: 'host-rpc', requestId: 'r', method: method as ChildHostRpcRequestMessage['method'], args: sent(args),
    });
    if (!answer.ok) throw new Error(answer.error?.message);
    return sent(answer.result);
  }));
}, 240_000);
afterAll(async () => {
  provideParentCaller(null);
  await instance?.stop();
});
beforeEach(async () => {
  meanwhile = async () => {};
  mayCall = () => {};
  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
    await inProcess('server', meanwhile);
    return { embedding: MADE, dimensions: 2 } as never;
  });
  holder = (await repos().characters.create({ name: 'Ottoline Marsh' } as never)).id;
  profileId = (await repos().embeddingProfiles.create({
    name: `Desk ${holder}`, provider: 'OLLAMA', modelName: 'm', baseUrl: 'http://127.0.0.1:1', isDefault: false, tags: [],
  } as never)).id;
});
afterEach(() => { setMemoryIndexChildListener(null); });

const memory = async (content: string, more: Partial<Memory> = {}): Promise<string> => (await repos().memories.create({
  characterId: holder, aboutCharacterId: null, content, summary: content, keywords: [], tags: [],
  importance: 0.5, reinforcedImportance: 0.5, reinforcementCount: 1, source: 'AUTO', relatedMemoryIds: [], embedding: OLD, ...more,
} as never)).id;
const pending = (entityId: string) => repos().embeddingStatus.create({
  entityType: 'MEMORY', entityId, profileId, status: 'PENDING', embeddedAt: null, error: null,
} as never);
const statusOf = (id: string) => (getRawDatabase()!
  .prepare('SELECT status FROM embedding_status WHERE entityId = ?').get(id) as { status: string } | undefined)?.status;
const storedVector = async (id: string) => Array.from((await repos().memories.findById(id))!.embedding!);
const cachedEntry = async (id: string) => (await memoryIndex.entries(holder)).find((entry) => entry.id === id);

/** The handler in the child. Answers its batch, which has not been applied. */
async function embed(id: string, attempts = 1): Promise<ChildWritePayload[]> {
  const job = {
    id: 'job-1', type: 'EMBEDDING_GENERATE', status: 'PROCESSING', attempts, maxAttempts: 3,
    payload: { entityType: 'MEMORY', entityId: id, profileId },
  } as unknown as BackgroundJob;
  return inProcess('child', () => runWithJobScope('job-1', async () => {
    await handleEmbeddingGenerate(job);
    return sent(await flushPendingWrites());
  }, 'EMBEDDING_GENERATE', (write) => { atOnce.push(write); }));
}
const atOnce: ChildWritePayload[] = [];
beforeEach(() => { atOnce.length = 0; });
const land = (writes: ChildWritePayload[]) => applyWritesUnsafe('job-1', writes, 'EMBEDDING_GENERATE');

it('stores the vector, and marks the memory embedded', async () => {
  const id = await memory('Keeps bees.');
  await pending(id);
  await land(await embed(id));
  expect(await storedVector(id)).toEqual([0, 1]);
  expect(statusOf(id)).toBe('EMBEDDED');
});

it('L081: a job whose batch never lands leaves the index as the rows are', async () => {
  const id = await memory('Keeps bees.');
  expect(Array.from((await cachedEntry(id))!.embedding)).toEqual([1, 0]);

  await embed(id); // and the job fails: nothing of its batch is applied

  expect(Array.from((await cachedEntry(id))!.embedding)).toEqual(await storedVector(id));
});

it('L081: leaves the status alone when the memory was edited meanwhile and the vector refused', async () => {
  const id = await memory('Keeps bees.');
  await pending(id);
  meanwhile = () => memoryIndex.upsert(holder, [{ id, embedding: EDITED, alongside: { content: 'Keeps geese.' }, madeFrom: 'written-together' }]);

  await land(await embed(id));

  expect(await storedVector(id)).toEqual([-1, 0]);
  expect(statusOf(id)).toBe('PENDING');
});

it('L081: writes no status for a memory deleted meanwhile', async () => {
  const id = await memory('Keeps bees.');
  await pending(id);
  meanwhile = () => retireMemories([id], { reason: 'item-delete' });

  await land(await embed(id));

  expect(statusOf(id)).toBeUndefined();
});

it('L081: keeps a memory archived meanwhile out of the hot index', async () => {
  const id = await memory('Keeps bees.');
  await memoryIndex.entries(holder);
  meanwhile = () => memoryIndex.setTier(holder, [id], 'cold');

  await embed(id);

  expect((await cachedEntry(id))!.metadata.tier).toBe('cold');
});

it('tells the job child to drop its copy once the vector is stored, and only then', async () => {
  const id = await memory('Keeps bees.');
  const told: string[] = [];
  setMemoryIndexChildListener((characterId) => told.push(characterId));
  await embed(id);
  expect(told).toEqual([holder]);

  meanwhile = () => repos().memories.updateForCharacter(holder, id, { content: 'Keeps geese.' });
  await embed(id);
  expect(told).toEqual([holder]);
});

it('fails, and marks nothing embedded, when the vector cannot be stored', async () => {
  const id = await memory('Keeps bees.');
  await pending(id);
  let mend = () => {};
  meanwhile = async () => { mend = instance!.breakTable('memories'); };
  try {
    await expect(embed(id)).rejects.toThrow();
  } finally {
    mend();
  }
  expect(await storedVector(id)).toEqual([1, 0]);
  expect(statusOf(id)).toBe('PENDING');
  expect(atOnce).toEqual([]);
});

it('does not record a failed embedding for a job that was cancelled, even on its last attempt', async () => {
  const id = await memory('Keeps bees.');
  mayCall = () => { throw new JobNoLongerClaimedError('gone'); };
  await expect(embed(id, 3)).rejects.toThrow('gone');
  expect(atOnce).toEqual([]);
});

it('is not undone with another job\'s batch that is being applied', async () => {
  const id = await memory('Keeps bees.');
  let undone: Promise<void> | undefined;
  meanwhile = async () => {
    undone = withConnectionTurn('main', 'a batch that fails', async () => {
      const db = getRawDatabase()!;
      db.exec('BEGIN');
      await new Promise((resolve) => setTimeout(resolve, 100));
      db.exec('ROLLBACK');
    });
  };
  await embed(id);
  await undone;
  expect(await storedVector(id)).toEqual([0, 1]);
});
