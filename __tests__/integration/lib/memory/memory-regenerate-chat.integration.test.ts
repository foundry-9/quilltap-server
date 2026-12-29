/**
 * Re-extracting a chat's memories replaces the extractions it still has queued
 * (L064). The rebuild reads every turn of the chat again, so a job left from
 * the last press would read its turn a second time, and each of its memories
 * would be counted twice.
 *
 * What goes is what the rebuild reads again, and nothing else: a turn begun
 * while the rebuild was being worked out keeps its job.
 *
 * A real instance with the real child proxy and the real apply. The jobs are
 * queued and never run.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { flushPendingWrites, getChildRepositoriesProxy, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleMemoryRegenerateChat } from '@/lib/background-jobs/handlers/memory-regenerate-chat';
import { handleChildJobResult, settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { memoryExtractionPassOf } from '@/lib/background-jobs/job-lanes';
import { enqueueMemoryExtraction, enqueueMemoryRegenerateChat } from '@/lib/background-jobs/queue-service';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import type { MemoryExtractionPayload } from '@/lib/schemas/job-payloads';
import type { BackgroundJob, BackgroundJobStatus } from '@/lib/schemas/types';

const FIRST_LINE = Date.parse('2026-05-06T07:08:09.000Z');

let instance: RealInstance | undefined;
let profileId: string;
let characterId: string;
const repos = () => getRepositories();

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  instance = await startRealInstance('regenerate-chat');
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as never)).id;
  characterId = (await repos().characters.create({ name: 'Wren Talloway' } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(() => {
  getRawDatabase()!.exec('DELETE FROM background_jobs');
  globalThis.__quilltapJobDispatcher = {
    pollTimer: null, stuckCheckTimer: null, wakeTimer: null, inFlight: new Map(), claiming: false, running: false,
    maxInFlight: 4, applyChain: Promise.resolve(), postCommitWork: new Set(), orphansReset: true,
  };
});
afterEach(async () => {
  await settlePostCommitWork();
  jest.restoreAllMocks();
  globalThis.__quilltapJobDispatcher = undefined;
});

interface Chat { id: string; seatId: string; said: number }
async function newChat(chatType: 'salon' | 'autonomous' = 'salon'): Promise<Chat> {
  const seatId = randomUUID();
  const at = new Date(FIRST_LINE).toISOString();
  const { id } = await repos().chats.create({
    title: 'The long watch', chatType,
    participants: [{
      id: seatId, type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId,
      displayOrder: 0, isActive: true, status: 'active', createdAt: at, updatedAt: at,
    }],
  } as never);
  return { id, seatId, said: 0 };
}
async function say(chat: Chat, role: 'USER' | 'ASSISTANT', content: string): Promise<string> {
  const id = randomUUID();
  await repos().chats.addMessage(chat.id, {
    id, type: 'message', role, content, attachments: [], createdAt: new Date(FIRST_LINE + 1_000 * chat.said++).toISOString(),
    ...(role === 'ASSISTANT' ? { participantId: chat.seatId } : {}),
  } as never);
  return id;
}
/** Two turns, each a question and its answer. */
async function twoTurns(): Promise<{ chat: Chat; openers: string[]; lines: string[] }> {
  const chat = await newChat();
  const lines: string[] = [];
  for (const [asked, answered] of [['Is it lit?', 'Since four.'], ['Who lit it?', 'I did.']]) {
    lines.push(await say(chat, 'USER', asked), await say(chat, 'ASSISTANT', answered));
  }
  return { chat, openers: [lines[0], lines[2]], lines };
}

/** The chat's extraction jobs in any status, oldest first. */
const extractions = (chat: Chat) => (getRawDatabase()!.prepare(
  `SELECT id, status, payload FROM background_jobs WHERE type = 'MEMORY_EXTRACTION' ORDER BY createdAt, id`,
).all() as Array<{ id: string; status: BackgroundJobStatus; payload: string }>)
  .map(row => ({ ...row, payload: JSON.parse(row.payload) as MemoryExtractionPayload }))
  .filter(row => row.payload.chatId === chat.id);
/** What each job reads: its turn, or its pass. */
const reads = (chat: Chat) => extractions(chat).map(({ payload }) => {
  const pass = memoryExtractionPassOf(payload);
  return pass === 'turn' ? payload.turnOpenerMessageId ?? payload.extractionAnchorMessageId ?? 'greeting' : pass;
}).sort();
const isThere = async (id: string) => (await repos().backgroundJobs.findById(id)) !== null;
const put = (id: string, status: BackgroundJobStatus) =>
  getRawDatabase()!.prepare('UPDATE background_jobs SET status = ?, attempts = 1 WHERE id = ?').run(status, id);

/** Press the button, and run the job as the child does. Its writes are still to land. */
async function rebuild(chat: Chat): Promise<{ job: BackgroundJob; writes: ChildWritePayload[] }> {
  const jobId = await enqueueMemoryRegenerateChat({ chatId: chat.id, connectionProfileId: profileId });
  put(jobId, 'PROCESSING');
  const job = (await repos().backgroundJobs.findById(jobId))!;
  process.env.QUILLTAP_JOB_CHILD = '1';
  _resetRepositoriesForTesting();
  try {
    const writes = await runWithJobScope(job.id, async () => {
      await handleMemoryRegenerateChat(job);
      return flushPendingWrites();
    }, job.type);
    return { job, writes: structuredClone(writes) };
  } finally {
    delete process.env.QUILLTAP_JOB_CHILD;
    _resetRepositoriesForTesting();
  }
}
const commit = async ({ job, writes }: { job: BackgroundJob; writes: ChildWritePayload[] }) => {
  await handleChildJobResult({ type: 'job-result', jobId: job.id, attempts: job.attempts, ok: true, writes });
  return (await repos().backgroundJobs.findById(job.id))?.status;
};
const press = async (chat: Chat) => commit(await rebuild(chat));

const live = (chat: Chat, more: Partial<MemoryExtractionPayload>) => enqueueMemoryExtraction({
  chatId: chat.id, turnOpenerMessageId: null, extractionAnchorMessageId: null, connectionProfileId: profileId, ...more,
});

describe('L064: pressing Re-extract Memories again', () => {
  it.each(['PENDING', 'PROCESSING', 'FAILED', 'PAUSED'] as const)(
    'leaves one job for each turn and each pass when the first press\'s jobs are %s',
    async status => {
      const { chat, openers } = await twoTurns();
      expect(await press(chat)).toBe('COMPLETED');
      const first = extractions(chat);
      for (const { id } of first) put(id, status);

      expect(await press(chat)).toBe('COMPLETED');

      expect(reads(chat)).toEqual([...openers, 'episode-fold', 'other-fold'].sort());
      for (const { id } of first) expect(await isThere(id)).toBe(false);
    },
  );

  it('leaves one for each speaker of an autonomous room, and one for a greeting', async () => {
    const room = await newChat('autonomous');
    const anchors = [await say(room, 'ASSISTANT', 'Four bells.'), await say(room, 'ASSISTANT', 'And all is well.')];
    const greeted = await newChat();
    const greeting = await say(greeted, 'ASSISTANT', 'Mind the step.');
    // As the greeting's own trigger queues it: closed by its line.
    await live(greeted, { extractionAnchorMessageId: greeting });
    for (const chat of [room, greeted]) for (let i = 0; i < 2; i++) await press(chat);

    expect(reads(room)).toEqual([...anchors, 'episode-fold', 'other-fold'].sort());
    expect(reads(greeted)).toEqual(['episode-fold', 'greeting', 'other-fold']);
  });

  it('does not apply the reading place of an extraction that was running', async () => {
    const { chat, openers, lines } = await twoTurns();
    const id = await live(chat, { turnOpenerMessageId: openers[1] });
    put(id, 'PROCESSING');

    await press(chat);
    await handleChildJobResult({
      type: 'job-result', jobId: id, attempts: 1, ok: true,
      writes: [{ method: 'memoryExtractionCursors.setCursor', args: [chat.id, 'turn', lines[3]] }],
    });

    expect(await repos().memoryExtractionCursors.findCursor(chat.id, 'turn')).toBeNull();
  });
});

describe('what the rebuild does not read again keeps its job', () => {
  it('a turn begun while the rebuild was worked out, and one begun after it', async () => {
    const { chat, openers } = await twoTurns();
    const covered = await live(chat, { turnOpenerMessageId: openers[1] });
    const worked = await rebuild(chat);
    const during = await say(chat, 'USER', 'Is that thunder?');
    const duringJob = await live(chat, { turnOpenerMessageId: during });
    expect(await commit(worked)).toBe('COMPLETED');
    const after = await say(chat, 'USER', 'It is.');
    const afterJob = await live(chat, { turnOpenerMessageId: after });

    expect([await isThere(covered), await isThere(duringJob), await isThere(afterJob)]).toEqual([false, true, true]);
    expect(reads(chat)).toEqual([...openers, during, after, 'episode-fold', 'other-fold'].sort());
  });

  it('a room\'s line spoken meanwhile', async () => {
    const room = await newChat('autonomous');
    await say(room, 'ASSISTANT', 'Four bells.');
    const worked = await rebuild(room);
    const during = await live(room, { extractionAnchorMessageId: await say(room, 'ASSISTANT', 'Five.') });
    await commit(worked);
    expect(await isThere(during)).toBe(true);
  });

  it('a scene close, a finished job, and another chat\'s', async () => {
    const { chat, openers } = await twoTurns();
    const other = await twoTurns();
    const finished = await live(chat, { turnOpenerMessageId: openers[0] });
    put(finished, 'COMPLETED');
    const kept = [
      finished,
      await live(chat, { pass: 'scene-close', sceneCloseId: randomUUID() }),
      await live(other.chat, { turnOpenerMessageId: other.openers[0] }),
    ];
    await press(chat);
    for (const id of kept) expect(await isThere(id)).toBe(true);
  });

  it('the episodes of a removed close\'s stretch, when the rebuild starts reading after it', async () => {
    const { chat, lines } = await twoTurns();
    const close = await repos().chatSceneCloses.create({
      chatId: chat.id, seq: 1, kind: 'filed', throughMessageId: lines[3], throughAt: new Date(FIRST_LINE + 3_000).toISOString(),
      title: 'The lamp', record: [],
    } as never);
    await repos().memories.create({
      characterId, chatId: chat.id, content: 'Wren lit the lamp.', summary: 'The lamp', keywords: [], tags: [],
      importance: 0.5, source: 'AUTO', relatedMemoryIds: [], kind: 'episodic', sceneCloseId: close.id, sourceMessageId: lines[3],
    } as never);
    const range = (from: string | null, through: string) => live(chat, {
      pass: 'episode-fold', backfill: true,
      episodeRange: { sceneCloseId: randomUUID(), afterMessageId: from, throughMessageId: through, skipCharacterIds: [] },
    });
    const before = await range(null, lines[1]);
    const lateLine = await say(chat, 'USER', 'What is that?');
    const after = await range(lines[3], lateLine);

    await press(chat);

    expect([await isThere(before), await isThere(after)]).toEqual([true, false]);
  });

  it('every job, when the rebuild cannot be saved', async () => {
    const { chat, openers } = await twoTurns();
    const waiting = await live(chat, { turnOpenerMessageId: openers[0] });
    const worked = await rebuild(chat);
    worked.writes.push({ method: 'backgroundJobs.create', args: [{ type: 'NOT_A_JOB_TYPE' }] });
    expect(await commit(worked)).not.toBe('COMPLETED');
    expect(extractions(chat).map(({ id }) => id)).toEqual([waiting]);
  });
});
