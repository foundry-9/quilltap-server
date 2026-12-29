/**
 * An established fact reaches every character also when the embedding provider
 * was down for some of them (L065): the job fails once each has had its try,
 * and the retry admits the ones missing without counting the others again.
 *
 * The queue, the handler as the job child runs it, the admission in the parent
 * and the tables are real, on a throwaway instance. Only the embedder, the
 * claimer and the channel between the two processes are stood in for.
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
import { enqueueEstablishedFactMemories } from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { resetAdmissionStateForTests } from '@/lib/memory/admission/admit';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';

/** Longer than a text search takes, which would answer "nothing found". */
const LONG_FACT = `The river has risen above the old mill. ${'The lower road is under water. '.repeat(40)}`.trim();

let instance: RealInstance;
let chatId: string;
let messageId: string;
let odalys: string;
let bertram: string;

const repos = () => getRepositories();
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

const seat = (characterId: string) => {
  const now = new Date().toISOString();
  return { id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', isActive: true, displayOrder: 0, createdAt: now, updatedAt: now };
};

/** Post a fact and queue its job. Answers the message's id. */
async function establish(content: string): Promise<string> {
  const id = randomUUID();
  await repos().chats.addMessage(chatId, {
    type: 'message', id, role: 'ASSISTANT', content, participantId: null, attachments: [],
    systemSender: 'host', systemKind: 'established-fact', createdAt: new Date().toISOString(),
  } as never);
  await enqueueEstablishedFactMemories({ chatId, messageId: id });
  return id;
}

/** One attempt of a job, as the claimer, the child and the dispatcher make it. The error it failed with, or null. */
async function attempt(id: string): Promise<string | null> {
  getRawDatabase()!.prepare(`UPDATE background_jobs SET status = 'PROCESSING', attempts = attempts + 1 WHERE id = ?`).run(id);
  const job = (await repos().backgroundJobs.findById(id)) as BackgroundJob;
  be('child');
  let failure: string | null = null;
  try {
    await runWithJobScope(id, async () => {
      await getHandler(job.type)(job);
      expect(flushPendingWrites()).toEqual([]);
    }, job.type);
  } catch (e) {
    failure = (e as Error).message;
  } finally {
    be('parent');
  }
  if (failure) await repos().backgroundJobs.markFailed(id, failure, job.attempts);
  else await repos().backgroundJobs.markCompleted(id, job.attempts);
  return failure;
}

/** The fact jobs that are not finished, oldest first. */
const waiting = () => (getRawDatabase()!
  .prepare(`SELECT id FROM background_jobs WHERE type = 'ESTABLISHED_FACT_MEMORIES' AND status NOT IN ('COMPLETED', 'DEAD') ORDER BY rowid`)
  .all() as Array<{ id: string }>).map((row) => row.id);

/** Who remembers a fact, with how often it was observed. */
const remembered = () => {
  const names = new Map([[odalys, 'odalys'], [bertram, 'bertram']]);
  const rows = getRawDatabase()!.prepare('SELECT characterId, reinforcementCount FROM memories ORDER BY rowid')
    .all() as Array<{ characterId: string; reinforcementCount: number }>;
  const times: Record<string, number> = {};
  for (const row of rows) {
    const name = names.get(row.characterId) ?? row.characterId;
    times[name] = (times[name] ?? 0) + row.reinforcementCount;
  }
  return times;
};

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('established-fact', { template: true });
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
  odalys = await make('Odalys');
  bertram = await make('Bertram');
  chatId = (await repos().chats.create({ title: 'The Flood', participants: [seat(odalys), seat(bertram)] } as never)).id;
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

it.each([
  ['a line', 'The river has risen above the old mill.', false],
  ['a line, and the server restarted between the attempts', 'The river has risen above the old mill.', true],
  ['a long text, and the server restarted between the attempts', LONG_FACT, true],
])('the one that missed out is admitted by the retry, and nobody is counted twice (%s)', async (_which, text, restarted) => {
  // Odalys is embedded; Bertram's two tries time out.
  embedder(null, timeout(), timeout());
  await establish(text);
  const [id] = waiting();
  expect(await attempt(id)).toMatch(/1 of 2 characters.*Request timed out/);
  expect(remembered()).toEqual({ odalys: 1 });

  // What the parent remembers of a job's admissions is in memory only.
  if (restarted) resetAdmissionStateForTests();
  embedder(null);
  expect(await attempt(id)).toBeNull();
  expect(remembered()).toEqual({ odalys: 1, bertram: 1 });
  expect(waiting()).toEqual([]);
});

it('a fact edited while its job waits for a retry is known once, in its new words', async () => {
  embedder(timeout());
  messageId = await establish('The bridge stands.');
  const [first] = waiting();
  await attempt(first);
  await repos().chats.updateMessage(chatId, messageId, { content: 'The bridge has fallen.' } as never);
  // The edit queues a job of its own, beside the one that waits.
  await enqueueEstablishedFactMemories({ chatId, messageId });
  embedder(null);
  for (const id of waiting()) expect(await attempt(id)).toBeNull();
  expect(remembered()).toEqual({ odalys: 1, bertram: 1 });
});

it('the same fact posted again is a second observation, also when its first attempt failed', async () => {
  await establish('The river has risen above the old mill.');
  await attempt(waiting()[0]);
  embedder(timeout());
  await establish('The river has risen above the old mill.');
  const [second] = waiting();
  await attempt(second);
  resetAdmissionStateForTests();
  embedder(null);
  expect(await attempt(second)).toBeNull();
  expect(remembered()).toEqual({ odalys: 2, bertram: 2 });
});
