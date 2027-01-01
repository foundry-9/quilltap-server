/**
 * A fold embeds its survivor again after it has changed the survivor's text. A
 * memory edited while that embedding is made keeps the vector of the edit, on
 * the row and in both copies of the index (L100, refactor 5.1 S6.P1).
 *
 * A real instance; only the provider and the job child are stand-ins.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// Admission's message to the job child; no child runs here.
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ patchChildMemoryIndex: jest.fn() }));

import '../../../helpers/real-instance-mocks';
jest.unmock('@/lib/embedding/vector-store');
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { patchChildMemoryIndex } from '@/lib/background-jobs/host/processor-host';
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { admitPrepared } from '@/lib/memory/admission/admit';
import { applyFold, reembedRow } from '@/lib/memory/admission/apply';
import { foldInto } from '@/lib/memory/admission/fold';
import { updateMemory } from '@/lib/memory/admission/update-memory';
import { memoryIndex } from '@/lib/memory/index-store';
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache';
import { retireMemories } from '@/lib/memory/retire';
import { getRepositories } from '@/lib/repositories/factory';
import type { Memory } from '@/lib/schemas/types';

const FIRST = new Float32Array([1, 0]);
/** What the fold's embedding call answers. */
const FOLDED = new Float32Array([0, 1]);
/** What the edit's own call answers. */
const EDITED = new Float32Array([-1, 0]);

let instance: RealInstance | undefined;
let holder: string;
const repos = () => getRepositories();

beforeAll(async () => { instance = await startRealInstance('reembed-row', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  jest.mocked(patchChildMemoryIndex).mockReset();
  jest.mocked(generateEmbeddingForUser).mockReset();
  holder = (await repos().characters.create({ name: 'Ottoline Marsh' } as never)).id;
});
afterEach(() => { setMemoryIndexChildListener(null); });

const remember = (more: Partial<Memory> = {}): Promise<Memory> => repos().memories.create({
  characterId: holder, aboutCharacterId: null, content: 'Keeps bees.', summary: 'Keeps bees.', keywords: [], tags: [],
  importance: 0.5, reinforcedImportance: 0.5, reinforcementCount: 1, source: 'AUTO', relatedMemoryIds: [], embedding: FIRST, ...more,
} as never);

/** The fold's call to the provider is held while `meanwhile` runs to its end; later calls are the edit's. */
function whileEmbedding(meanwhile: () => Promise<unknown>, answer: () => Float32Array = () => FOLDED): void {
  jest.mocked(generateEmbeddingForUser)
    .mockResolvedValue({ embedding: EDITED, dimensions: 2 } as never)
    .mockImplementationOnce(async () => {
      await meanwhile();
      return { embedding: answer(), dimensions: 2 } as never;
    });
}
const edit = (id: string) => async () => {
  expect(await updateMemory(holder, id, { summary: 'Keeps geese.' }, { userId: 'user-1' })).toMatchObject({ ok: true });
};
const row = async (id: string) => (await repos().memories.findById(id))!;
const cachedVector = async (id: string) => {
  const entry = (await memoryIndex.entries(holder)).find((e) => e.id === id);
  return entry && Array.from(entry.embedding);
};
const foldOf = (survivor: Memory) =>
  foldInto(survivor, [{ content: 'Keeps bees for Marguerite.' }], { footnoteCap: 5, entityCap: 12 });

it('stores the vector of a memory nobody touched', async () => {
  const memory = await remember();
  await memoryIndex.entries(holder); // the index is loaded, as in a running server
  whileEmbedding(async () => {});

  expect(Array.from((await reembedRow(memory))!)).toEqual([0, 1]);

  expect(Array.from((await row(memory.id)).embedding!)).toEqual([0, 1]);
  expect(await cachedVector(memory.id)).toEqual([0, 1]);
});

it('L100: leaves the vector of an edit made meanwhile, and answers null', async () => {
  const memory = await remember();
  await memoryIndex.entries(holder);
  whileEmbedding(edit(memory.id));

  const answer = await reembedRow(memory);

  expect((await row(memory.id)).summary).toBe('Keeps geese.');
  expect(Array.from((await row(memory.id)).embedding!)).toEqual([-1, 0]);
  expect(await cachedVector(memory.id)).toEqual([-1, 0]);
  expect(answer).toBeNull();
});

it('L100: a fold answers the survivor as the edit left it, with the vector of its text', async () => {
  const memory = await remember();
  whileEmbedding(edit(memory.id));

  const survivor = (await applyFold(memory, foldOf(memory), { userId: 'user-1' }))!;

  const stored = await row(memory.id);
  expect(stored.content).toContain('[+] Marguerite');
  expect(Array.from(stored.embedding!)).toEqual([-1, 0]);
  expect(embeddedMemoryHash(survivor)).toBe(embeddedMemoryHash(stored));
  expect(Array.from(survivor.embedding!)).toEqual([-1, 0]);
});

it('a fold whose embedding fails after an edit answers the vector of the edit too', async () => {
  const memory = await remember();
  whileEmbedding(edit(memory.id), () => { throw new Error('the provider did not answer'); });

  const survivor = (await applyFold(memory, foldOf(memory), { userId: 'user-1' }))!;

  expect(survivor.summary).toBe('Keeps geese.');
  expect(Array.from(survivor.embedding!)).toEqual([-1, 0]);
});

it('a fold whose survivor is deleted meanwhile hands out no vector for it', async () => {
  const memory = await remember();
  await memoryIndex.entries(holder);
  whileEmbedding(() => retireMemories([memory.id], { reason: 'item-delete' }));

  const survivor = (await applyFold(memory, foldOf(memory), { userId: 'user-1' }))!;

  expect(survivor.embedding).toBeUndefined();
  expect(await cachedVector(memory.id)).toBeUndefined();
});

describe('the job child\'s copy, after an archived memory was brought back by a fold', () => {
  const told: string[] = [];
  const admitAgain = () => admitPrepared({
    row: {
      characterId: holder, aboutCharacterId: null, content: 'Keeps bees for Marguerite.', summary: 'Keeps bees.',
      keywords: [], tags: [], importance: 0.5, source: 'AUTO', kind: 'semantic',
    },
    // Close enough to fold its words in, and short of a near-duplicate.
    embedding: new Float32Array([0.87, Math.sqrt(1 - 0.87 ** 2)]),
    embeddingProvider: 'OPENAI', embeddingAttempts: 1, userId: 'user-1', notes: [],
  } as never);
  beforeEach(() => {
    told.length = 0;
    setMemoryIndexChildListener((characterId) => told.push(characterId));
  });

  it('L100: is given the vector of an edit made meanwhile', async () => {
    const { id } = await remember({ tier: 'cold' });
    whileEmbedding(edit(id));

    expect((await admitAgain()).action.kind).toBe('promote-and-reinforce');

    await new Promise((done) => setImmediate(done));
    const [, entries] = jest.mocked(patchChildMemoryIndex).mock.calls.at(-1)!;
    expect(entries.map((e) => [e.id, Array.from(e.embedding), e.tier])).toEqual([[id, [-1, 0], 'hot']]);
  });

  it('is dropped when the memory can no longer be read', async () => {
    const { id } = await remember({ tier: 'cold' });
    let mend = () => {};
    whileEmbedding(async () => { mend = instance!.breakTable('memories'); });
    try {
      expect((await admitAgain()).action.kind).toBe('promote-and-reinforce');
    } finally {
      mend();
    }

    await new Promise((done) => setImmediate(done));
    expect(patchChildMemoryIndex).not.toHaveBeenCalled();
    expect(told).toEqual([holder]);
    expect((await row(id)).tier).toBe('hot');
  });
});

describe('a memory edited while admission scores it, before the fold writes', () => {
  /** A vector of the former profile's length: admission scores the memory by embedding its text again. */
  const FORMER = new Float32Array([1, 0, 0]);
  const admit = (more: { content?: string; entities?: string[]; embedding?: Float32Array } = {}) => admitPrepared({
    row: {
      characterId: holder, aboutCharacterId: null, content: more.content ?? 'Keeps bees for Marguerite.', summary: 'Keeps bees.',
      keywords: [], tags: [], importance: 0.5, source: 'AUTO', kind: 'semantic', entities: more.entities ?? [],
    },
    embedding: more.embedding ?? new Float32Array([0.87, Math.sqrt(1 - 0.87 ** 2)]),
    embeddingProvider: 'OPENAI', embeddingAttempts: 1, userId: 'user-1', notes: [],
  } as never);
  /** Each text has its own vector. The first call is the scoring; `meanwhile` runs to its end inside it. */
  function whileScoring(meanwhile: () => Promise<unknown>): void {
    let scoring = true;
    jest.mocked(generateEmbeddingForUser).mockImplementation(async (text) => {
      if (scoring) {
        scoring = false;
        await meanwhile();
        return { embedding: FIRST, dimensions: 2 } as never;
      }
      const embedding = !text.includes('geese') ? new Float32Array([0, -1]) : text.includes('Marguerite') ? FOLDED : EDITED;
      return { embedding, dimensions: 2 } as never;
    });
  }

  it('L100: has the vector of the edit and the added detail together', async () => {
    const { id } = await remember({ embedding: FORMER });
    whileScoring(edit(id));

    expect((await admit()).action.kind).toBe('reinforce');

    const stored = await row(id);
    expect(stored).toMatchObject({ summary: 'Keeps geese.', content: expect.stringContaining('[+] Marguerite') });
    expect(Array.from(stored.embedding!)).toEqual([0, 1]);
    expect(await cachedVector(id)).toEqual([0, 1]);
  });

  it('L100: a fold whose caller read the survivor before the edit embeds the text that is there', async () => {
    const memory = await remember();
    whileScoring(async () => {});
    await generateEmbeddingForUser('the scoring');
    await edit(memory.id)();

    await applyFold(memory, foldOf(memory), { userId: 'user-1' });

    expect(Array.from((await row(memory.id)).embedding!)).toEqual([0, 1]);
  });

  it('keeps the names another writer added beside the ones the fold adds', async () => {
    const { id } = await remember({ embedding: FORMER });
    whileScoring(() => repos().memories.updateForCharacter(holder, id, { entities: ['Tilbury'] }));

    expect((await admit({ entities: ['Marguerite'] })).action.kind).toBe('reinforce');

    expect((await row(id)).entities).toEqual(['Tilbury', 'Marguerite']);
  });

  it('L100: brought back from the archive by a count alone, it goes to the job child with the vector of the edit', async () => {
    const { id } = await remember({ tier: 'cold', embedding: FORMER });
    whileScoring(edit(id));

    expect((await admit({ content: 'Keeps bees.', embedding: FIRST })).action).toMatchObject({ kind: 'promote-and-reinforce', withFootnotes: false });

    await new Promise((done) => setImmediate(done));
    const [, entries] = jest.mocked(patchChildMemoryIndex).mock.calls.at(-1)!;
    expect(entries.map((e) => [e.id, Array.from(e.embedding), e.tier])).toEqual([[id, [-1, 0], 'hot']]);
  });
});
