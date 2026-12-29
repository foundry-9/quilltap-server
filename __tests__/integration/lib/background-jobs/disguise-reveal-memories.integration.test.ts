/**
 * A character that learns who was under a disguise remembers it, also when the
 * embedding provider is down at that moment (L308). The memory was admitted
 * inside the request that took the disguise off. An outage rejected it, and
 * nothing tried again.
 *
 * The wear operations, the queue, the handler as the job child runs it, the
 * admission in the parent and the tables are real, on a throwaway instance.
 * Only the embedder, the claimer and the channel between the two processes are
 * stood in for.
 */

// An ES module that Jest cannot load; only the theme tools, among the handlers' imports, read fonts.
jest.mock('fontkit', () => ({}));
jest.unmock('@/lib/embedding/vector-store');
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true), notifyChild: jest.fn(), patchChildMemoryIndex: jest.fn(),
}));
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }));
jest.mock('@/lib/embedding/embedding-service', () => ({
  ...jest.requireActual('@/lib/embedding/embedding-service'),
  generateEmbeddingForUser: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { getHandler } from '@/lib/background-jobs/handlers/child-handlers';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { BackgroundJobsRepository } from '@/lib/database/repositories/background-jobs.repository';
import { followUpDisguisedArrivals } from '@/lib/disguises/arrival';
import { disguiseLedgerRow } from '@/lib/disguises/ledger';
import { takeOffDisguise } from '@/lib/disguises/wear';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { resetAdmissionStateForTests } from '@/lib/memory/admission/admit';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types';
import type { BackgroundJob } from '@/lib/schemas/types';

const REVEAL_JOB = 'DISGUISE_REVEAL_MEMORIES';

let instance: RealInstance;
let chatId: string;
let wearer: string;
let odalys: string;
let bertram: string;

const repos = () => getRepositories();

/** What the OpenAI SDK throws when the provider does not answer. */
const timeout = () => new Error('Request timed out.');

/** An embedder that answers each call in turn: an error to throw, or null to embed. The last answer repeats. */
function embedder(...answers: Array<Error | null>): void {
  let call = 0;
  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
    const answer = answers[Math.min(call++, answers.length - 1)] ?? null;
    if (answer) throw answer;
    return { embedding: new Float32Array([1, 0, 0]), model: 'm', dimensions: 3, provider: 'OPENAI' };
  });
}

function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

const seat = (characterId: string, controlledBy: 'llm' | 'user' = 'llm') => {
  const now = new Date().toISOString();
  return { id: randomUUID(), type: 'CHARACTER', characterId, controlledBy, status: 'active', isActive: true, displayOrder: 0, createdAt: now, updatedAt: now };
};

/** The queued reveal jobs that are not finished. */
const waiting = async () => (await repos().backgroundJobs.findAll())
  .filter((job) => (job.type as string) === REVEAL_JOB && job.status !== 'COMPLETED' && job.status !== 'DEAD');

/** One attempt of every waiting reveal job, as the claimer, the child and the dispatcher make it. The errors of those that failed. */
async function attempt(): Promise<string[]> {
  const failures: string[] = [];
  for (const { id } of await waiting()) {
    getRawDatabase()!.prepare(`UPDATE background_jobs SET status = 'PROCESSING', attempts = attempts + 1 WHERE id = ?`).run(id);
    const job = (await repos().backgroundJobs.findById(id)) as BackgroundJob;
    be('child');
    let error: Error | null = null;
    try {
      await runWithJobScope(id, async () => {
        await getHandler(job.type)(job);
        // It admits through the parent and buffers nothing.
        expect(flushPendingWrites()).toEqual([]);
      }, job.type);
    } catch (e) {
      error = e as Error;
    } finally {
      be('parent');
    }
    if (error) {
      failures.push(error.message);
      await repos().backgroundJobs.markFailed(id, error.message, job.attempts);
    } else {
      await repos().backgroundJobs.markCompleted(id, job.attempts);
    }
  }
  return failures;
}

/** Who remembers it, with how often it was observed: a memory each time, or one that was counted again. */
const remembered = async () => {
  const names = new Map([[wearer, 'wearer'], [odalys, 'odalys'], [bertram, 'bertram']]);
  const rows = getRawDatabase()!
    .prepare('SELECT characterId, aboutCharacterId, content, source, reinforcementCount FROM memories ORDER BY rowid')
    .all() as Array<{ characterId: string; aboutCharacterId: string; content: string; source: string; reinforcementCount: number }>;
  for (const row of rows) expect(row).toMatchObject({ aboutCharacterId: wearer, source: 'MANUAL', content: expect.stringContaining('was Wilhelmina in disguise.') });
  const times: Record<string, number> = {};
  for (const row of rows) {
    const name = names.get(row.characterId) ?? row.characterId;
    times[name] = (times[name] ?? 0) + row.reinforcementCount;
  }
  return times;
};

const snapshot = {
  disguiseId: randomUUID(), name: 'Count Orlov', aliases: [], pronouns: null, age: null, identity: '', description: '',
  physicalDescription: '', physicalPrompts: {}, humanoid: true, wearerNotes: '', outfit: [], portraitImageId: null,
  source: null, takenAt: '2026-12-01T10:00:00.000Z',
} as unknown as DisguiseSnapshot;

/** Wilhelmina is in the room as Count Orlov, by a ledger row of a covert put-on. */
async function wears(knownTo: ChatDisguiseTimelineRow['knownTo'] = []): Promise<ChatDisguiseTimelineRow> {
  const chat = (await repos().chats.findById(chatId))!;
  const row = await repos().disguiseTimeline.record(disguiseLedgerRow(
    { chatId, participantId: chat.participants[0].id, characterId: wearer, source: 'operator', effectiveAt: new Date().toISOString() },
    { kind: 'on', snapshot, announcement: 'none', knownTo, outfitEntryBefore: null },
  ));
  return row!;
}

/** Everyone watches the disguise come off. */
async function reveal(): Promise<void> {
  await wears();
  const chat = (await repos().chats.findById(chatId))!;
  await takeOffDisguise({ chatId, participantId: chat.participants[0].id, announce: 'reveal' } as never);
}

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('disguise-reveal', { template: true });
}, 240_000);

afterAll(async () => {
  delete process.env.QUILLTAP_JOB_CHILD;
  await instance?.stop();
});

beforeEach(async () => {
  be('parent');
  __resetProxyCacheForTesting();
  resetAdmissionStateForTests();
  getRawDatabase()!.exec('DELETE FROM memories; DELETE FROM background_jobs;');
  const make = async (name: string) => (await repos().characters.create({ name, description: 'Of the company.' } as never)).id;
  wearer = await make('Wilhelmina');
  odalys = await make('Odalys');
  bertram = await make('Bertram');
  const operator = await make('Olive');
  chatId = (await repos().chats.create({
    title: 'The Winter Ball', participants: [seat(wearer), seat(odalys), seat(bertram), seat(operator, 'user')],
  } as never)).id;
  embedder(null);
  jest.mocked(callHost).mockReset().mockImplementation(async (method, request) => {
    be('parent');
    try {
      // A clone's typed array is of Node's realm, which Jest's `instanceof` does not know.
      const sent = structuredClone(request) as { embedding: Float32Array };
      const args = [{ ...sent, embedding: new Float32Array(sent.embedding) }];
      const res = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method, args });
      if (!res.ok) throw new Error(res.error?.message);
      return structuredClone(res.result) as never;
    } finally {
      be('child');
    }
  });
});

describe('while the embedding provider is down (L308)', () => {
  it('the disguise comes off, and each character that watched remembers it once the provider answers', async () => {
    embedder(timeout());
    await reveal();
    expect(await remembered()).toEqual({});

    await attempt();
    expect(await remembered()).toEqual({});

    embedder(null);
    expect(await attempt()).toEqual([]);
    expect(await remembered()).toEqual({ odalys: 1, bertram: 1 });
    expect(await waiting()).toEqual([]);
  });

  it('a character that arrives in a disguise the company knows of is remembered in the same way', async () => {
    embedder(timeout());
    const row = await wears('everyone');
    const chat = (await repos().chats.findById(chatId))!;
    await followUpDisguisedArrivals(repos(), chat, new Map([[row.participantId, row]]));
    embedder(null);
    await attempt();
    expect(await remembered()).toEqual({ odalys: 1, bertram: 1 });
  });

  it('one that misses out does not stop the other; the job fails, and the retry admits only the one missing', async () => {
    // Odalys is embedded; Bertram's two tries time out.
    embedder(null, timeout(), timeout());
    await reveal();
    const failures = await attempt();
    expect(await remembered()).toEqual({ odalys: 1 });
    expect(failures).toEqual([expect.stringMatching(/not saved for 1 of 2 characters.*Request timed out/)]);

    embedder(null);
    expect(await attempt()).toEqual([]);
    expect(await remembered()).toEqual({ odalys: 1, bertram: 1 });
  });

  it('counts nobody twice when the server was restarted between the attempts', async () => {
    embedder(null, timeout(), timeout());
    await reveal();
    await attempt();
    // What the parent remembers of a job's admissions is in memory only.
    resetAdmissionStateForTests();
    embedder(null);
    await attempt();
    expect(await remembered()).toEqual({ odalys: 1, bertram: 1 });
  });

  it('a later unmasking is a second observation, also when its first attempt failed', async () => {
    await reveal();
    await attempt();
    embedder(timeout());
    await reveal();
    await attempt();
    resetAdmissionStateForTests();
    embedder(null);
    await attempt();
    expect(await remembered()).toEqual({ odalys: 2, bertram: 2 });
  });
});

describe('what is not tried again', () => {
  it.each([
    ['a text that can never be embedded', 'the input length exceeds the context length'],
    ['no embedding profile', 'No embedding profile configured'],
  ])('%s: the memory is dropped and the job ends', async (_which, message) => {
    embedder(new Error(message));
    await reveal();
    expect(await attempt()).toEqual([]);
    expect(await remembered()).toEqual({});
    expect(await waiting()).toEqual([]);
  });

  it('a chat that was deleted meanwhile', async () => {
    embedder(timeout());
    await reveal();
    getRawDatabase()!.prepare('DELETE FROM chats WHERE id = ?').run(chatId);
    embedder(null);
    expect(await attempt()).toEqual([]);
    expect(await remembered()).toEqual({});
  });

  it('a character that was archived or deleted meanwhile; the other still learns it', async () => {
    embedder(timeout());
    await reveal();
    getRawDatabase()!.prepare('UPDATE characters SET archivedAt = ? WHERE id = ?').run(new Date().toISOString(), odalys);
    embedder(null);
    expect(await attempt()).toEqual([]);
    expect(await remembered()).toEqual({ bertram: 1 });
  });
});

it('a character that cannot be read is tried again, not taken for one that is gone', async () => {
  await reveal();
  const mend = instance.breakTable('characters');
  let failures: string[];
  try {
    failures = await attempt();
  } finally {
    mend();
  }
  expect(await remembered()).toEqual({});
  expect(failures).toHaveLength(1);
  expect(await attempt()).toEqual([]);
  expect(await remembered()).toEqual({ odalys: 1, bertram: 1 });
});

it('the disguise comes off also when the memory cannot be queued', async () => {
  const create = jest.spyOn(BackgroundJobsRepository.prototype, 'create').mockRejectedValue(new Error('database is locked'));
  try {
    await reveal();
  } finally {
    create.mockRestore();
  }
  expect((await repos().disguiseTimeline.findByChatId(chatId)).at(-1)).toMatchObject({ kind: 'off', announcement: 'reveal' });
  expect(await waiting()).toEqual([]);
});

it('a character with two seats remembers it once', async () => {
  const chat = (await repos().chats.findById(chatId))!;
  await repos().chats.update(chatId, { participants: [...chat.participants, seat(odalys)] } as never);
  await reveal();
  await attempt();
  expect(await remembered()).toEqual({ odalys: 1, bertram: 1 });
});
