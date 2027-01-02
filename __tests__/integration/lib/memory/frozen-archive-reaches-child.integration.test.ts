/**
 * The job child's frozen memory archive follows a memory that is deleted or
 * edited in the server (L099, refactor 5.1 S6.P6).
 *
 * An autonomous room's turns run in the job child, which keeps an archive of
 * its own per character and chat. The child must hear of the change, or its
 * room goes on with the memory in its Memory Anchors until the chat's next
 * compaction.
 *
 * A real instance and the real dispatcher. One Jest process stands for both:
 * `inProcess` exchanges the archives the two hold, and a message to the child
 * waits in `sent` until `deliver()` hands it to the child's own handler.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
  patchChildMemoryIndex: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
jest.unmock('@/lib/embedding/vector-store');
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(async () => ({ embedding: new Float32Array([0, 1]), dimensions: 2 })),
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { handleInvalidate } from '@/lib/background-jobs/child/cache-invalidation';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe, invalidateFrozenArchivesForCompletedJob, startDispatcher } from '@/lib/background-jobs/host/job-dispatcher';
import { notifyChild } from '@/lib/background-jobs/host/processor-host';
import { updateMemory } from '@/lib/memory/admission/update-memory';
import { supersedeStaleMemoriesOnHost } from '@/lib/memory/admission/staleness-writes';
import { getOrComputeFrozenArchive, type FrozenArchive } from '@/lib/memory/recall/archive';
import { retireMemories } from '@/lib/memory/retire';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';
import { processSingleton } from '@/lib/utils/process-singleton';

const ROOM = 'room-1';
const GENERATION = 3;

/** The archives of whichever process is not running now. */
let others: Array<[string, unknown]> = [];
const held = () => processSingleton('cache.memory.frozenArchive', () => new Map<string, unknown>());
function exchangeArchives(): void {
  const mine = [...held()];
  held().clear();
  for (const [key, value] of others) held().set(key, value);
  others = mine;
}

/** Run `work` as the job child; the suite is the server outside it. */
async function inChild<T>(work: () => Promise<T>): Promise<T> {
  process.env.QUILLTAP_JOB_CHILD = '1';
  _resetRepositoriesForTesting();
  exchangeArchives();
  try {
    return await work();
  } finally {
    exchangeArchives();
    delete process.env.QUILLTAP_JOB_CHILD;
    _resetRepositoriesForTesting();
  }
}

type Sent = Parameters<typeof notifyChild>;
const sent: Sent[] = [];
async function deliver(): Promise<void> {
  const messages = sent.splice(0);
  await inChild(async () => {
    for (const [target, key] of messages) await handleInvalidate(target, key);
  });
}

let instance: RealInstance | undefined;
let holder: string;
const repos = () => getRepositories();

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('frozen-archive', { template: true });
  startDispatcher(() => false);
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  held().clear();
  others = [];
  sent.length = 0;
  // The child has no child of its own to tell.
  jest.mocked(notifyChild).mockImplementation((...message: Sent) => {
    if (!process.env.QUILLTAP_JOB_CHILD) sent.push(message);
  });
  holder = (await repos().characters.create({ name: 'Ottoline Marsh' } as never)).id;
});

const memory = async (content: string, characterId = holder): Promise<string> => (await repos().memories.create({
  characterId, aboutCharacterId: null, content, summary: content, keywords: [], tags: [],
  importance: 0.5, reinforcedImportance: 0.5, reinforcementCount: 1, source: 'AUTO', relatedMemoryIds: [],
  embedding: new Float32Array([1, 0]),
} as never)).id;
const archive = (characterId = holder) => getOrComputeFrozenArchive(characterId, ROOM, GENERATION);
const childArchive = (characterId = holder) => inChild(() => archive(characterId));
const summaries = (of: FrozenArchive) => of.anchors.map((m) => m.summary).sort();

it('L099: a memory deleted in the server leaves the archive the child holds', async () => {
  const bees = await memory('Keeps bees.');
  await memory('Plays the cello.');
  expect(summaries(await childArchive())).toEqual(['Keeps bees.', 'Plays the cello.']);

  await retireMemories([bees], { reason: 'item-delete' });
  await deliver();

  expect(summaries(await childArchive())).toEqual(['Plays the cello.']);
});

it('L099: a memory edited in the server is in the child\'s archive as it now reads', async () => {
  const id = await memory('Keeps bees.');
  expect(summaries(await childArchive())).toEqual(['Keeps bees.']);

  const edited = await updateMemory(holder, id, { content: 'Keeps geese.', summary: 'Keeps geese.' }, { userId: 'u' });
  expect(edited.ok).toBe(true);
  await deliver();

  expect(summaries(await childArchive())).toEqual(['Keeps geese.']);
});

it('L099: a memory a newer one overtook leaves the archive the child holds', async () => {
  const stale = await memory('The bridge is shut.');
  const by = await memory('The bridge is open.');
  await childArchive();

  await supersedeStaleMemoriesOnHost({ characterId: holder, moves: [{ staleId: stale, supersededById: by, why: 'It opened.' }] } as never);
  await deliver();

  expect(summaries(await childArchive())).toEqual(['The bridge is open.']);
});

it('L099: what maintenance changed reaches the child once its job has committed', async () => {
  const id = await memory('Keeps bees.');
  await childArchive();
  await repos().memories.updateForCharacter(holder, id, { summary: 'Keeps bees and geese.' });

  await invalidateFrozenArchivesForCompletedJob({
    id: 'job-1', type: 'MEMORY_MAINTENANCE', payload: { characterId: holder, reason: 'scheduled' },
  } as unknown as BackgroundJob);
  await deliver();

  expect(summaries(await childArchive())).toEqual(['Keeps bees and geese.']);
});

it('a memory deleted by a job of the child leaves the archives of both processes', async () => {
  const bees = await memory('Keeps bees.');
  await memory('Plays the cello.');
  await archive();
  await childArchive();
  sent.length = 0;

  const writes = await inChild(() => runWithJobScope('job-1', async () => {
    await retireMemories([bees], { reason: 'chat-wipe', keep: 'manual' });
    return flushPendingWrites();
  }, 'MEMORY_REGENERATE_CHAT'));
  // Not before the batch has committed: the child would read the old rows again.
  expect(sent).toEqual([]);
  await applyWritesUnsafe('job-1', writes, 'MEMORY_REGENERATE_CHAT');
  await deliver();

  expect(summaries(await archive())).toEqual(['Plays the cello.']);
  expect(summaries(await childArchive())).toEqual(['Plays the cello.']);
});

it('leaves the other characters\' archives in the child, byte for byte', async () => {
  const other = (await repos().characters.create({ name: 'Wren Talloway' } as never)).id;
  await memory('Collects maps.', other);
  const mine = await memory('Keeps bees.');
  const before = await childArchive(other);

  await retireMemories([mine], { reason: 'item-delete' });
  await deliver();

  expect(await childArchive(other)).toBe(before);
});

it('leaves the archives alone when a job only writes to a memory', async () => {
  await memory('Keeps bees.');
  const before = await archive();
  const childBefore = await childArchive();

  const writes = await inChild(() => runWithJobScope('job-1', async () => {
    await repos().memories.incrementReinforcement(holder, before.anchors[0].id, new Date().toISOString(), 1);
    await repos().memories.updateForCharacter(holder, before.anchors[0].id, { importance: 0.6 });
    return flushPendingWrites();
  }, 'MEMORY_EXTRACTION'));
  await applyWritesUnsafe('job-1', writes, 'MEMORY_EXTRACTION');
  await deliver();

  expect(await archive()).toBe(before);
  expect(await childArchive()).toBe(childBefore);
});
