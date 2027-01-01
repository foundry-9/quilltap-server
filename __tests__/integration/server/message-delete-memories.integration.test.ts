/**
 * Deleting a message and the memories of its turn (refactor 5.1, S7.P1), on a
 * real instance: the rows go first and the memories after them, and a step that
 * fails leaves what it did not reach. A test runs the queued jobs itself, over
 * a stubbed model that records the lines it is shown.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/auth/session');

// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// The message route reaches the theme tools, whose font reader is an ESM package Jest cannot load.
jest.mock('fontkit', () => ({}));
// Nothing here may claim a job: the queue is what the tests read.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}));

// A regenerate is real from its route to the job it queues; the seat, its context and the provider's words are stand-ins.
jest.mock('@/lib/services/chat-message/participant-resolver.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/participant-resolver.service'),
  resolveRespondingParticipant: async (_repos: unknown, chat: { participants: Array<{ id: string; characterId: string }> }, seatId: string) => {
    const characterParticipant = chat.participants.find((p) => p.id === seatId)!;
    return {
      characterParticipant, character: { id: characterParticipant.characterId, name: 'Odalys' },
      connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'm', parameters: {} }, apiKey: 'key', isMultiCharacter: true,
    };
  },
  loadAllParticipantData: async () => ({ participantCharacters: new Map() }),
}));
jest.mock('@/lib/services/chat-message/context-builder.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/context-builder.service'),
  buildMessageContext: async () => ({ formattedMessages: [], builtContext: {}, isInitialMessage: false }),
}));
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/streaming.service'),
  streamMessage: async function* () {
    yield { content: 'say-anew', done: false };
    yield { content: '', done: true, rawResponse: {} };
  },
}));
jest.mock('@/lib/services/dangerous-content/retry-uncensored', () => ({
  ...jest.requireActual('@/lib/services/dangerous-content/retry-uncensored'),
  resolveTextRetryUnderstudy: async () => ({
    ok: true, understudy: { profile: { id: require('crypto').randomUUID(), name: 'Back Room', provider: 'OPENROUTER', modelName: 'm' }, apiKey: '' },
  }),
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import { updateInstanceSettings } from '@/lib/instance-settings';
import type { MemoryExtractionPayload } from '@/lib/schemas/job-payloads';
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse';
import { FOLD_MEMORY_KEYWORD } from '@/lib/memory/recall/tags';
import { PRIOR_TURN_CONTEXT_HEADING } from '@/lib/memory/extraction/window';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import { enqueueMemoryExtraction } from '@/lib/background-jobs/queue-service';
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction';
import {
  assessMessageEditImpact,
  regenerateEditedMessageMemories,
  retireTurnMemoriesBeforeReread,
  settleMemoriesOfLines,
} from '@/lib/services/chat-message/message-edit-impact';
import type { MessageEvent } from '@/lib/schemas/types';
import { DELETE, POST } from '@/server/routes/v1/messages/[id]/route';
import { POST as POST_IN_CHAT } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route';

let instance: RealInstance;
let profileId: string;
let holders: string[];
const repos = () => getRepositories();
const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

const createProfile = () => repos().connections.create({
  name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
} as never, { id: profileId });
// A chat made with no profile takes the one there is away for the test.
afterEach(async () => { if (!(await repos().connections.findById(profileId))) await createProfile(); });

beforeAll(async () => {
  instance = await startRealInstance('message-delete-memories');
  profileId = randomUUID();
  await createProfile();
  holders = [];
  for (const name of ['Odalys', 'Tobias']) holders.push((await repos().characters.create({ name } as never)).id);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

/** One entry for each call of the model: the lines given as material, and those given as context only. */
let calls: Array<{ read: string[]; context: string[] }>;
/** What happens while the next call is out; once. */
let duringCall: (() => Promise<unknown>) | null;
let answers = 0;
beforeEach(() => {
  calls = [];
  duringCall = null;
  const linesIn = (text: string) => [...new Set([...text.matchAll(/say-(\w+)/g)].map((m) => m[1]))];
  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
    const embedding = new Float32Array(1024);
    embedding[answers % 1024] = 1;
    return { embedding, model: 'm', dimensions: 1024, provider: 'TEST' } as never;
  });
  jest.mocked(executeCheapLLMTask).mockImplementation(async (_selection, messages, _user, parse) => {
    const text = messages.map((m) => m.content).join('\n');
    const prior = text.indexOf(PRIOR_TURN_CONTEXT_HEADING);
    const material = prior === -1 ? 0 : text.lastIndexOf('TURN TRANSCRIPT');
    calls.push({ read: linesIn(text.slice(material)), context: prior === -1 ? [] : linesIn(text.slice(prior, material)) });
    const change = duringCall;
    duringCall = null;
    await change?.();
    const words = `Telling ${++answers}.`;
    const raw = JSON.stringify([{ subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, entities: [] }]);
    return { success: true, result: (parse as (raw: string) => unknown)(raw) } as never;
  });
});

type Line = { id: string; role: 'USER' | 'ASSISTANT'; seat?: number } & Record<string, unknown>;

/**
 * A chat of two characters; each line is a minute after the one before. Without
 * `profile` there is none at all: a chat whose seats have none uses the default.
 */
async function newChat(lines: Line[], { profile = true, chatType = 'salon', seated = 2 } = {}) {
  if (!profile) await repos().connections.delete(profileId);
  const seats = holders.slice(0, seated).map((characterId, displayOrder) => ({
    id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', ...(profile ? { connectionProfileId: profileId } : {}),
    displayOrder, isActive: true, createdAt: at(0), updatedAt: at(0),
  }));
  const chat = await repos().chats.create({ title: 'The orangery', participants: seats, tags: [], contextSummary: null, chatType } as never);
  for (const [i, { seat, ...line }] of lines.entries()) {
    await repos().chats.addMessage(chat.id, {
      type: 'message', content: `Line ${i}`, createdAt: at(i + 1), attachments: [],
      ...(seat === undefined ? {} : { participantId: seats[seat].id }), ...line,
    } as never);
  }
  return chat.id;
}

const ids = <K extends string>(...names: K[]) => Object.fromEntries(names.map((name) => [name, randomUUID()])) as Record<K, string>;

/** One turn in which two characters answer, and a turn after it. */
async function twoCharacterTurn(options?: { profile?: boolean }) {
  const m = ids('user', 'first', 'second', 'nextUser', 'nextReply');
  const chatId = await newChat([
    { id: m.user, role: 'USER' }, { id: m.first, role: 'ASSISTANT', seat: 0 }, { id: m.second, role: 'ASSISTANT', seat: 1 },
    { id: m.nextUser, role: 'USER' }, { id: m.nextReply, role: 'ASSISTANT', seat: 0 },
  ], options);
  return { chatId, ...m };
}

const remember = async (chatId: string, sourceMessageId: string, content: string, extra: Record<string, unknown> = {}) =>
  (await repos().memories.create({
    characterId: holders[0], aboutCharacterId: null, chatId, sourceMessageId, content, summary: content, keywords: [], tags: [],
    importance: 0.6, reinforcedImportance: 0.6, source: 'AUTO', embedding: new Float32Array([1, 0, 0]), ...extra,
  } as never)).id;
/** The names of the memories still stored, read past validation. */
const left = (memories: Record<string, string>) =>
  Object.keys(memories).filter((name) => getRawDatabase()!.prepare('SELECT 1 FROM memories WHERE id = ?').get(memories[name]));
const linesOf = async (chatId: string) => (await repos().chats.getMessages(chatId)).map((m) => m.id);
const rereads = (chatId: string) =>
  (getRawDatabase()!.prepare(`SELECT payload FROM background_jobs WHERE type = 'MEMORY_EXTRACTION'`).all() as Array<{ payload: string }>)
    .map(({ payload }) => JSON.parse(payload) as MemoryExtractionPayload)
    .filter((payload) => payload.chatId === chatId);

/**
 * Delete a line: asked plainly, with the person's answer (and the number of other lines' memories it was
 * given on, `warnedOf`), or with a choice saved earlier (`asked: false`).
 */
async function remove(id: string, memoryAction?: string, { asked = true, warnedOf }: { asked?: boolean; warnedOf?: number | string } = {}) {
  const query = memoryAction
    ? `?memoryAction=${memoryAction}${asked ? '&skipConfirmation=true' : ''}${warnedOf === undefined ? '' : `&warnedOf=${warnedOf}`}`
    : '';
  const res = await (DELETE as unknown as (req: Request, ctx: unknown) => Promise<Response>)(
    new Request(`http://localhost/api/v1/messages/${id}${query}`, { method: 'DELETE' }),
    { params: Promise.resolve({ id }) },
  );
  return { status: res.status, body: await res.json() };
}

const extractions = (chatId: string, statuses: Array<'PENDING' | 'PROCESSING'> = ['PENDING']) =>
  repos().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', statuses, { payloadField: 'chatId', payloadValue: chatId });
type Job = Awaited<ReturnType<typeof extractions>>[number];
/** Run one job as the queue does: claimed, handled, completed. */
async function runJob(job: Job) {
  const claimed = { status: 'PROCESSING', attempts: 1, startedAt: new Date().toISOString() };
  await repos().backgroundJobs.update(job.id, claimed as never);
  await handleMemoryExtraction({ ...job, ...claimed } as never);
  await repos().backgroundJobs.markCompleted(job.id);
}
/** Run the chat's waiting extractions, and those they queue. */
async function runWaiting(chatId: string) {
  for (let n = 0; n < 10; n++) {
    const [next] = await extractions(chatId);
    if (!next) return;
    await runJob(next);
  }
  throw new Error('the jobs keep queueing each other');
}
const liveJob = (chatId: string, opener: string, extra = {}) => repos().backgroundJobs.create({
  type: 'MEMORY_EXTRACTION', status: 'PENDING', priority: 200, attempts: 0, maxAttempts: 3, lastError: null,
  scheduledAt: at(0), startedAt: null, completedAt: null, payload: { chatId, turnOpenerMessageId: opener, connectionProfileId: profileId }, ...extra,
} as never);
/** The texts of the chat's memories that are stored. */
const textsOf = (chatId: string) =>
  (getRawDatabase()!.prepare('SELECT content FROM memories WHERE chatId = ? ORDER BY createdAt').all(chatId) as Array<{ content: string }>).map((m) => m.content);

/** Run `work` while the database refuses to delete from `table`. */
async function whileDeletesFail<T>(table: string, work: () => Promise<T>): Promise<T> {
  const db = getRawDatabase()!;
  db.exec(`CREATE TEMP TRIGGER refuse_delete BEFORE DELETE ON main."${table}" BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
  try {
    return await work();
  } finally {
    db.exec('DROP TRIGGER temp.refuse_delete');
  }
}

describe.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('%s', (action) => {
  it('leaves the line and its memories when the line cannot be deleted (L122)', async () => {
    const { chatId, first, second } = await twoCharacterTurn();
    const memories = { turn: await remember(chatId, second, 'The figs are ripe.') };

    const { status } = await whileDeletesFail('chat_messages', () => remove(second, action));

    expect(status).toBe(500);
    expect(await linesOf(chatId)).toEqual(expect.arrayContaining([first, second]));
    expect(left(memories)).toEqual(['turn']);
    expect(rereads(chatId)).toEqual([]);
  });

  it('takes what the whole turn formed, and keeps what only carries its stamp (L130, L136)', async () => {
    const { chatId, first, second, nextReply } = await twoCharacterTurn();
    const memories = {
      turn: await remember(chatId, second, 'The figs are ripe.'),
      heardByTheOther: await remember(chatId, second, 'Odalys grows figs.', { characterId: holders[1] }),
      keystone: await remember(chatId, first, 'Odalys never lies.', { keystone: true }),
      scene: await remember(chatId, first, 'They met in the orangery.', { kind: 'episodic', sceneCloseId: randomUUID() }),
      episode: await remember(chatId, first, 'An afternoon among the figs.', { kind: 'episodic', keywords: [AUTOMATIC_EPISODE_KEYWORD] }),
      fold: await remember(chatId, second, 'Tobias tires easily.', { aboutCharacterId: holders[1], keywords: [FOLD_MEMORY_KEYWORD] }),
      byHand: await remember(chatId, second, 'Ask about the glass.', { source: 'MANUAL' }),
      nextTurn: await remember(chatId, nextReply, 'It rained.'),
    };

    const asked = await remove(first);
    expect(asked.body).toMatchObject({ requiresConfirmation: true, memoryCount: 2, messageIds: [first] });
    expect(await linesOf(chatId)).toContain(first);

    const { status, body } = await remove(first, action);
    expect(status).toBe(200);
    expect(body).toMatchObject({ success: true, memoriesDeleted: 2 });
    expect(await linesOf(chatId)).not.toContain(first);
    expect(left(memories)).toEqual(['keystone', 'scene', 'episode', 'fold', 'byHand', 'nextTurn']);
  });

  it('asks nothing when all that is stamped with the line outlives it (L136)', async () => {
    const { chatId, second } = await twoCharacterTurn();
    const memories = { keystone: await remember(chatId, second, 'Odalys never lies.', { keystone: true }) };
    expect((await remove(second)).body).toMatchObject({ success: true, memoriesDeleted: 0 });
    expect(left(memories)).toEqual(['keystone']);
  });
});

it('"Delete and regenerate" queues one reread of what is left of the turn (L139)', async () => {
  const { chatId, user, first, second } = await twoCharacterTurn();
  await remember(chatId, second, 'The figs are ripe.');

  await remove(second, 'REGENERATE_MEMORIES');

  const jobs = rereads(chatId);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({ chatId, turnOpenerMessageId: user, connectionProfileId: profileId, backfill: true });
  expect(jobs[0].reread!.messageIds).toEqual(expect.arrayContaining([second]));
  expect(await linesOf(chatId)).toContain(first);
});

it('asks about the turn when only its last line carries the stamp (L130)', async () => {
  const { chatId, user, second } = await twoCharacterTurn();
  await remember(chatId, second, 'The figs are ripe.');
  expect((await remove(user)).body).toMatchObject({ requiresConfirmation: true, memoryCount: 1, memorySource: 'turn', messageIds: [user] });
});

it('"Keep memories" deletes the line and nothing else', async () => {
  const { chatId, second } = await twoCharacterTurn();
  const memories = { turn: await remember(chatId, second, 'The figs are ripe.') };
  expect((await remove(second, 'KEEP_MEMORIES')).body).toMatchObject({ success: true, memoriesDeleted: 0 });
  expect(await linesOf(chatId)).not.toContain(second);
  expect(left(memories)).toEqual(['turn']);
});

it('a damaged memory is counted and goes with its line; one that may be an episode stays', async () => {
  const { chatId, second } = await twoCharacterTurn();
  const memories = {
    sound: await remember(chatId, second, 'The figs are ripe.'),
    damaged: await remember(chatId, second, 'The pears are not.'),
    odd: await remember(chatId, second, 'An afternoon.'),
  };
  const db = getRawDatabase()!;
  db.prepare(`UPDATE memories SET importance = 7 WHERE id = ?`).run(memories.damaged);
  db.prepare(`UPDATE memories SET kind = 'unheard-of' WHERE id = ?`).run(memories.odd);

  expect((await remove(second)).body).toMatchObject({ requiresConfirmation: true, memoryCount: 2 });
  expect((await remove(second, 'DELETE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 2 });
  expect(left(memories)).toEqual(['odd']);
});

it('a line that went while its memories could not says which half is left', async () => {
  const { chatId, second } = await twoCharacterTurn();
  const memories = { turn: await remember(chatId, second, 'The figs are ripe.') };

  const { status, body } = await whileDeletesFail('memories', () => remove(second, 'DELETE_MEMORIES'));

  expect(status).toBe(200);
  expect(body).toMatchObject({ success: true, memoriesDeleted: 0, memoryDeleteFailed: true });
  expect(await linesOf(chatId)).not.toContain(second);
  expect(left(memories)).toEqual(['turn']);
});

it('"Delete and regenerate" with no profile deletes the line, keeps the memories and says so', async () => {
  const { chatId, second } = await twoCharacterTurn({ profile: false });
  const memories = { turn: await remember(chatId, second, 'The figs are ripe.') };
  expect((await remove(second, 'REGENERATE_MEMORIES')).body)
    .toMatchObject({ success: true, memoriesDeleted: 0, memoryJobId: null, memoryRegenerateFailed: true });
  expect(await linesOf(chatId)).not.toContain(second);
  expect(left(memories)).toEqual(['turn']);
  expect(rereads(chatId)).toEqual([]);
});

it('every version of a regenerated line goes, with the memories of any of them', async () => {
  const m = ids('user', 'old', 'new');
  const chatId = await newChat([
    { id: m.user, role: 'USER' },
    { id: m.old, role: 'ASSISTANT', seat: 0, swipeGroupId: 'g', swipeIndex: 0 },
    { id: m.new, role: 'ASSISTANT', seat: 0, swipeGroupId: 'g', swipeIndex: 1 },
  ]);
  const memories = { old: await remember(chatId, m.old, 'The figs are ripe.'), new: await remember(chatId, m.new, 'The figs are green.') };
  expect((await remove(m.new)).body).toMatchObject({ memoryCount: 2, isSwipeGroup: true, messageIds: [m.old, m.new] });
  expect((await remove(m.new, 'DELETE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 2 });
  expect(await linesOf(chatId)).toEqual([m.user]);
  expect(left(memories)).toEqual([]);
});

it('a turn with two thousand memories goes in one delete', async () => {
  const { chatId, first, second } = await twoCharacterTurn();
  const seed = await remember(chatId, second, 'The figs are ripe.');
  const db = getRawDatabase()!;
  const columns = (db.prepare(`PRAGMA table_info(memories)`).all() as Array<{ name: string }>).map(({ name }) => `"${name}"`);
  const copy = db.prepare(`INSERT INTO memories (${columns.join(', ')}) SELECT ${columns.map((c) => (c === '"id"' ? '?' : c)).join(', ')} FROM memories WHERE id = ?`);
  db.transaction(() => { for (let i = 1; i < 2000; i++) copy.run(randomUUID(), seed); })();
  expect((await remove(first, 'DELETE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 2000 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE chatId = ?').get(chatId)).toEqual({ n: 0 });
});

/** A chat of named lines, `u…` the operator's, `a…` and `b…` the two characters'; each says its own name. */
async function say(lines: Array<string | (Record<string, unknown> & { name: string })>, options?: Parameters<typeof newChat>[1]) {
  const rows = lines.map((line) => (typeof line === 'string' ? { name: line } : line) as Record<string, unknown> & { name: string });
  const m = ids(...rows.map(({ name }) => name));
  const chatId = await newChat(rows.map(({ name, ...extra }) => ({
    id: m[name], content: `say-${name}`, role: name[0] === 'u' ? 'USER' : 'ASSISTANT',
    ...(name[0] === 'a' ? { seat: 0 } : name[0] === 'b' ? { seat: 1 } : {}), ...extra,
  }) as Line), options);
  return { chatId, m };
}
const CARINA = { name: 'carina', systemSender: 'carina', carinaMeta: { answererId: randomUUID(), question: 'Who keeps the figs?' } };
const FACT = { name: 'fact', systemSender: 'host', systemKind: 'established-fact' };

describe('what goes and what stays (rework of S7.P1)', () => {
  it('deleting the line that opened a turn leaves the memories of the turn its replies join, and reads only those replies', async () => {
    const { chatId, m } = await say(['u1', 'b1', 'u2', 'b2']);
    const memories = {
      byHand: await remember(chatId, m.b1, 'Odalys rewrote this one.'),
      weighty: await remember(chatId, m.b1, 'It was told nine times.', { importance: 0.95, reinforcementCount: 9 }),
      own: await remember(chatId, m.b2, 'The figs are ripe.'),
    };
    expect((await remove(m.u2)).body).toMatchObject({ memoryCount: 1 });
    expect((await remove(m.u2, 'REGENERATE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 1, memoryRegenerateFailed: false });
    await runWaiting(chatId);

    expect(left(memories)).toEqual(['byHand', 'weighty']);
    expect(getRawDatabase()!.prepare('SELECT content, reinforcementCount FROM memories WHERE id = ?').get(memories.weighty))
      .toEqual({ content: 'It was told nine times.', reinforcementCount: 9 });
    expect(calls.length).toBeGreaterThan(0);
    // An operator's own words are always quoted as the turn's first; no memory of the turn before is formed from them.
    for (const call of calls) expect(call).toEqual({ read: ['u1', 'b2'], context: ['b1'] });
  });

  it('a reread already waiting for the turn whose opener goes leaves the turn before alone too', async () => {
    const { chatId, m } = await say(['u1', 'b1', 'u2', 'a2', 'b2']);
    const memories = { before: await remember(chatId, m.b1, 'It rained.') };
    await remember(chatId, m.b2, 'The figs are ripe.');
    await remove(m.a2, 'REGENERATE_MEMORIES');
    await remove(m.u2, 'REGENERATE_MEMORIES');
    await runWaiting(chatId);
    expect(left(memories)).toEqual(['before']);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.flatMap((call) => call.read)).not.toContain('b1');
  });

  describe.each([
    ['a blank reply', { name: 'junk', role: 'ASSISTANT', seat: 1, content: '' }],
    ['a silent line', { name: 'junk', role: 'ASSISTANT', seat: 1, isSilentMessage: true }],
    ['a tool row', { name: 'junk', role: 'TOOL' }],
  ])('%s, which formed no memory', (_what, junk) => {
    it.each([undefined, 'DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('takes none with it and asks nothing (%s)', async (action) => {
      const { chatId, m } = await say(['u1', 'a1', junk, 'b1']);
      const memories = { turn: await remember(chatId, m.b1, 'The figs are ripe.') };
      expect((await remove(m.junk, action)).body).toMatchObject({ success: true, memoriesDeleted: 0, memoryJobId: null, memoryRegenerateFailed: false });
      expect(await linesOf(chatId)).not.toContain(m.junk);
      expect(left(memories)).toEqual(['turn']);
      expect(rereads(chatId)).toEqual([]);
    });
  });

  describe('a Carina answer inside the turn', () => {
    const turn = async () => {
      const { chatId, m } = await say(['u1', 'a1', CARINA, 'b1']);
      const memories = { turn: await remember(chatId, m.b1, 'The figs are ripe.'), answer: await remember(chatId, m.carina, 'Tobias keeps them.') };
      const chat = (await repos().chats.findById(chatId))!;
      const messages = (await repos().chats.getMessages(chatId)).filter((line): line is MessageEvent => line.type === 'message');
      return { chatId, m, memories, chat, messages, lineOf: (id: string) => messages.find((line) => line.id === id)! };
    };

    it.each(['u1', 'a1', 'b1'] as const)('keeps its memory when %s is deleted', async (line) => {
      const { m, memories } = await turn();
      expect((await remove(m[line])).body).toMatchObject({ memoryCount: 1 });
      await remove(m[line], 'DELETE_MEMORIES');
      expect(left(memories)).toEqual(['answer']);
    });

    it.each(['edited', 'regenerated'] as const)('keeps it when another line is %s', async (how) => {
      const { chat, messages, lineOf, m, memories } = await turn();
      expect(await assessMessageEditImpact(chat, messages, lineOf(m.a1))).toMatchObject({ memoryCount: 1 });
      if (how === 'edited') await regenerateEditedMessageMemories(chat, messages, lineOf(m.a1));
      else await settleMemoriesOfLines('regenerate', chat, messages, [m.a1], { reread: true, othersToTake: [memories.turn] });
      expect(left(memories)).toEqual(['answer']);
    });

    it('keeps it when a reread clears up after another job', async () => {
      const { chatId, m, memories } = await turn();
      await retireTurnMemoriesBeforeReread({
        chatId, turnOpenerMessageId: m.u1, connectionProfileId: profileId, reread: { messageIds: [m.a1], reason: 'message-edit' },
      });
      expect(left(memories)).toEqual(['answer']);
    });
  });

  it.each([
    ['a reply beside another', ['u1', 'a1', 'b1'], 'b1', undefined, true],
    ['a Carina answer', ['u1', 'a1', CARINA], 'carina', undefined, false],
    ['an established fact', ['u1', 'a1', FACT], 'fact', undefined, false],
    ['the only line of a turn', ['a1'], 'a1', undefined, false],
    ['the only reply to the operator', ['u1', 'a1'], 'a1', undefined, false],
    ['a line of a room', ['a1', 'b1', 'a2'], 'b1', { chatType: 'autonomous' }, false],
  ] as const)('the question says whether anything is left to read: %s', async (_what, lines, line, options, rereadable) => {
    const { chatId, m } = await say([...lines], options);
    const memories = { own: await remember(chatId, m[line], 'The figs are ripe.') };
    expect((await remove(m[line])).body).toMatchObject({ requiresConfirmation: true, memoryCount: 1, rereadable });

    const { body } = await remove(m[line], 'REGENERATE_MEMORIES');
    expect(body).toMatchObject({ memoriesDeleted: 1, memoryRegenerateFailed: false, memoryDeleteFailed: false });
    expect(!!body.memoryJobId).toBe(rereadable);
    expect(rereads(chatId)).toHaveLength(rereadable ? 1 : 0);
    expect(left(memories)).toEqual([]);
  });

  it('a user\'s line left alone is read again when a character the user plays said it', async () => {
    const { chatId, m } = await say([{ name: 'u1', seat: 0 }, 'b1']);
    const { participants } = (await repos().chats.findById(chatId))!;
    await repos().chats.update(chatId, { participants: participants.map((p, i) => (i === 0 ? { ...p, controlledBy: 'user' } : p)) } as never);
    await remember(chatId, m.b1, 'The figs are ripe.');
    expect((await remove(m.b1)).body).toMatchObject({ rereadable: true });
    expect((await remove(m.b1, 'REGENERATE_MEMORIES')).body.memoryJobId).toBeTruthy();
    await runWaiting(chatId);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('a second line deleted while the first reread runs leaves nothing it said', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1', 'a2']);
    await remember(chatId, m.a2, 'The figs are ripe.');
    await remove(m.a2, 'REGENERATE_MEMORIES');
    duringCall = () => remove(m.b1, 'REGENERATE_MEMORIES');
    await runWaiting(chatId);
    expect(calls.some((call) => call.read.includes('b1'))).toBe(true);
    // Only what the last reading formed is stored, and it was shown no deleted line.
    const last = calls.at(-1)!;
    expect(last.read).toEqual(['u1', 'a1']);
    const byLast = calls.filter((call) => !call.read.includes('b1')).length;
    expect(textsOf(chatId).length).toBeLessThanOrEqual(byLast);
    expect(textsOf(chatId).length).toBeGreaterThan(0);
  });

  it('"Delete memories too" while a job of the turn runs takes what that job stamps with the line', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1']);
    const live = await liveJob(chatId, m.u1);
    duringCall = () => remove(m.b1, 'DELETE_MEMORIES');
    const stampedWith = (id: string) => getRawDatabase()!.prepare('SELECT id FROM memories WHERE sourceMessageId = ?').all(id).length;
    await runJob(live as Job);
    expect(stampedWith(m.b1)).toBeGreaterThan(0);
    const others = stampedWith(m.a1);
    const before = calls.length;
    await runWaiting(chatId);
    expect(stampedWith(m.b1)).toBe(0);
    // Each speaker's memories carry that speaker's own line.
    expect(stampedWith(m.a1)).toBe(others);
    expect(calls).toHaveLength(before);
  });

  it('two deletes in one turn leave one waiting reread', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1', 'a2']);
    await remember(chatId, m.a2, 'The figs are ripe.');
    await remove(m.a2, 'REGENERATE_MEMORIES');
    await remember(chatId, m.b1, 'The pears are not.');
    await remove(m.b1, 'REGENERATE_MEMORIES');
    expect(rereads(chatId)).toHaveLength(1);
    expect(rereads(chatId)[0].reread!.messageIds).toEqual(expect.arrayContaining([m.a2, m.b1]));
  });
});

describe('what else may happen before the job runs (second rework of S7.P1)', () => {
  let minute = 30;
  /** Say one more line in a chat made by `say`; `a…` and `b…` are the two characters'. */
  async function then(chatId: string, m: Record<string, string>, name: string, extra: Record<string, unknown> = {}) {
    const { participants } = (await repos().chats.findById(chatId))!;
    m[name] = randomUUID();
    await repos().chats.addMessage(chatId, {
      type: 'message', id: m[name], role: name[0] === 'u' ? 'USER' : 'ASSISTANT', content: `say-${name}`, createdAt: at(minute++), attachments: [],
      ...(name[0] === 'u' ? {} : { participantId: participants[name[0] === 'a' ? 0 : 1].id }), ...extra,
    } as never);
  }
  const live = (chatId: string, opener: string) =>
    enqueueMemoryExtraction({ chatId, turnOpenerMessageId: opener, extractionAnchorMessageId: null, connectionProfileId: profileId });
  /** How often a model was asked for each line's own speaker's memories of it. */
  const selfReadsOf = (name: string) =>
    jest.mocked(executeCheapLLMTask).mock.calls.filter(([, , , , task], i) => task === 'memory-extraction-self' && calls[i]?.read.includes(name)).length;
  const stamped = (id: string) =>
    (getRawDatabase()!.prepare('SELECT id FROM memories WHERE sourceMessageId = ?').all(id) as Array<{ id: string }>).map((row) => row.id);

  beforeEach(() => jest.mocked(executeCheapLLMTask).mockClear());

  describe('a new reply in the turn is read once although a clear-up waits', () => {
    it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('after the only reply was deleted while the job ran (%s)', async (action) => {
      const { chatId, m } = await say(['u1', 'a1']);
      await live(chatId, m.u1);
      duringCall = () => remove(m.a1, action);
      await runJob((await extractions(chatId))[0]);
      await then(chatId, m, 'a2');
      await live(chatId, m.u1);
      await runWaiting(chatId);
      expect(stamped(m.a1)).toEqual([]);
      expect(stamped(m.a2).length).toBeGreaterThan(0);
      expect(selfReadsOf('a2')).toBe(1);
    });

    it('beside a reply that was there', async () => {
      const { chatId, m } = await say(['u1', 'a1', 'b1']);
      await live(chatId, m.u1);
      duringCall = () => remove(m.a1, 'DELETE_MEMORIES');
      await runJob((await extractions(chatId))[0]);
      await then(chatId, m, 'b2');
      await live(chatId, m.u1);
      await runWaiting(chatId);
      expect(stamped(m.b2).length).toBeGreaterThan(0);
      expect(selfReadsOf('b2')).toBe(1);
    });

    it('when its own job was claimed too soon and queues itself again', async () => {
      const { chatId, m } = await say(['u1', 'a1']);
      await live(chatId, m.u1);
      const [first] = await extractions(chatId);
      duringCall = async () => {
        await remove(m.a1, 'DELETE_MEMORIES');
        await then(chatId, m, 'a2');
        const own = await liveJob(chatId, m.u1, { createdAt: at(50) });
        await runJob(own as Job);
      };
      await runJob(first);
      await runWaiting(chatId);
      expect(stamped(m.a2).length).toBeGreaterThan(0);
      expect(selfReadsOf('a2')).toBe(1);
    });

    it('beside a reread of the lines that joined the turn', async () => {
      const { chatId, m } = await say(['u1', 'a1', 'u2', 'b2']);
      await live(chatId, m.u1);
      await live(chatId, m.u2);
      await runWaiting(chatId);
      await remove(m.u2, 'REGENERATE_MEMORIES');
      await then(chatId, m, 'a3');
      await live(chatId, m.u1);
      calls = [];
      jest.mocked(executeCheapLLMTask).mockClear();
      await runWaiting(chatId);
      // One reading, in which each of the two speakers is asked for its own.
      expect(selfReadsOf('a3')).toBe(2);
      expect(selfReadsOf('b2')).toBe(2);
      for (const id of [m.a1, m.b2, m.a3]) expect(stamped(id).length).toBeGreaterThan(0);
    });
  });

  it('a second opener deleted with "Keep memories" keeps them, while the lines of the first wait to be read', async () => {
    const { chatId, m } = await say(['u0', 'a0', 'u1', 'b1', 'u2', 'b2']);
    const memories = { kept: await remember(chatId, m.b1, 'It rained.', { characterId: holders[1] }), first: await remember(chatId, m.a0, 'The gate was shut.') };
    await remember(chatId, m.b2, 'The figs are ripe.', { characterId: holders[1] });
    await remove(m.u2, 'REGENERATE_MEMORIES');
    await remove(m.u1, 'KEEP_MEMORIES');
    await runWaiting(chatId);
    expect(left(memories)).toEqual(['kept', 'first']);
    expect(selfReadsOf('b2')).toBe(1);
    expect(selfReadsOf('b1')).toBe(0);
  });

  it('a listener\'s memory carries a line that says something, not a blank reply after it', async () => {
    const { chatId, m } = await say(['u1', 'a1']);
    await live(chatId, m.u1);
    await runWaiting(chatId);
    await then(chatId, m, 'b1');
    await then(chatId, m, 'b2', { content: '' });
    await live(chatId, m.u1);
    await runWaiting(chatId);
    expect(stamped(m.b2)).toEqual([]);
    expect(stamped(m.b1).length).toBeGreaterThan(1);
    await remove(m.b1, 'DELETE_MEMORIES');
    expect(stamped(m.b1)).toEqual([]);
  });

  it('a blank reply that an older version stamped a memory with is asked about, for that memory alone', async () => {
    const { chatId, m } = await say(['u1', 'a1', { name: 'b1', content: '' }]);
    const memories = { turn: await remember(chatId, m.a1, 'The figs are ripe.'), onBlank: await remember(chatId, m.b1, 'Tobias listened.') };
    expect((await remove(m.b1)).body).toMatchObject({ requiresConfirmation: true, memoryCount: 1, memorySource: 'turn', rereadable: true });
    expect((await remove(m.b1, 'DELETE_MEMORIES')).body).toMatchObject({ memoriesDeleted: 1 });
    expect(left(memories)).toEqual(['turn']);
  });

  it('a joined line that is regenerated before it is read again is read as it stands now', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'u2', 'b2']);
    await remember(chatId, m.b2, 'The figs are ripe.');
    await remove(m.u2, 'REGENERATE_MEMORIES');
    await repos().chats.updateMessage(chatId, m.b2, { swipeGroupId: 'g', swipeIndex: 0 } as never);
    await then(chatId, m, 'b3', { swipeGroupId: 'g', swipeIndex: 1, createdAt: at(4) });
    await runWaiting(chatId);
    expect(stamped(m.b3).length).toBeGreaterThan(0);
    expect(calls.flatMap((call) => call.read)).not.toContain('b2');
  });
});

/** The owner's ruling of 2027-01-01: all of the turn's memories go, and the person is warned first. */
describe('the warning that memories of other lines go too', () => {
  const unasked = { asked: false };
  const jobsOf = (chatId: string) => rereads(chatId).length;
  /** A turn the operator began and one character carried on with thirty replies, each read by the real handler when it was said. */
  async function longTurn() {
    const names = Array.from({ length: 30 }, (_, i) => `a${i + 1}`);
    const { chatId, m } = await say(['u1'], { seated: 1 });
    const { participants } = (await repos().chats.findById(chatId))!;
    for (const [i, name] of names.entries()) {
      m[name] = randomUUID();
      await repos().chats.addMessage(chatId, {
        type: 'message', id: m[name], role: 'ASSISTANT', content: `say-${name}`, createdAt: at(i + 2), attachments: [], participantId: participants[0].id,
      } as never);
      await runJob(await liveJob(chatId, m.u1) as Job);
    }
    return { chatId, m };
  }

  it('deleting one of thirty replies counts thirty memories, 29 of them of other lines, and a saved choice asks', async () => {
    const { chatId, m } = await longTurn();
    const question = { requiresConfirmation: true, memoryCount: 30, memoryCountBeyondLine: 29, messageIds: [m.a15] };
    expect((await remove(m.a15)).body).toMatchObject({ ...question, savedAction: null });
    const jobs = jobsOf(chatId);
    for (const savedAction of ['DELETE_MEMORIES', 'REGENERATE_MEMORIES']) {
      expect((await remove(m.a15, savedAction, unasked)).body).toMatchObject({ ...question, savedAction });
    }
    expect(await linesOf(chatId)).toContain(m.a15);
    expect(textsOf(chatId)).toHaveLength(30);
    expect(jobsOf(chatId)).toBe(jobs);

    expect((await remove(m.a15, 'DELETE_MEMORIES')).body).toMatchObject({ success: true, memoriesDeleted: 30 });
    expect(await linesOf(chatId)).not.toContain(m.a15);
    expect(textsOf(chatId)).toEqual([]);
  }, 120_000);

  it('the only reply of a turn has none of other lines: the question says so, and a saved choice acts at once', async () => {
    const { chatId, m } = await say(['u1', 'a1'], { seated: 1 });
    await runJob(await liveJob(chatId, m.u1) as Job);
    expect((await remove(m.a1)).body).toMatchObject({ requiresConfirmation: true, memoryCount: 1, memoryCountBeyondLine: 0 });
    expect((await remove(m.a1, 'DELETE_MEMORIES', unasked)).body).toMatchObject({ success: true, memoriesDeleted: 1 });
    expect(textsOf(chatId)).toEqual([]);
  });

  it('in a turn two characters answered, each line counts what the other\'s carries', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1']);
    await runJob(await liveJob(chatId, m.u1) as Job);
    const carriedBy = (id: string) => getRawDatabase()!.prepare('SELECT id FROM memories WHERE sourceMessageId = ?').all(id).length;
    const [a, b] = [carriedBy(m.a1), carriedBy(m.b1)];
    expect(Math.min(a, b)).toBeGreaterThan(0);
    expect((await remove(m.a1)).body).toMatchObject({ memoryCount: a + b, memoryCountBeyondLine: b });
    expect((await remove(m.b1)).body).toMatchObject({ memoryCount: a + b, memoryCountBeyondLine: a });
    expect((await remove(m.u1)).body).toMatchObject({ memoryCount: a + b, memoryCountBeyondLine: a + b });
  });

  it('every version of a regenerated reply is the line in hand', async () => {
    const { chatId, m } = await say([
      'u1', { name: 'a1', swipeGroupId: 'g', swipeIndex: 0 }, { name: 'a2', swipeGroupId: 'g', swipeIndex: 1 }, 'b1',
    ]);
    await remember(chatId, m.a1, 'The figs are ripe.');
    await remember(chatId, m.a2, 'The figs are green.');
    expect((await remove(m.a2)).body).toMatchObject({ memoryCount: 2, memoryCountBeyondLine: 0, isSwipeGroup: true });
    await remember(chatId, m.b1, 'It rained.');
    expect((await remove(m.a2)).body).toMatchObject({ memoryCount: 3, memoryCountBeyondLine: 1, isSwipeGroup: true });
  });

  it('a saved "Delete and regenerate" with no profile asks nothing, deletes the line and keeps the memories', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1'], { profile: false });
    const memories = { own: await remember(chatId, m.a1, 'The figs are ripe.'), other: await remember(chatId, m.b1, 'It rained.') };
    expect((await remove(m.a1, 'DELETE_MEMORIES', unasked)).body).toMatchObject({ requiresConfirmation: true, memoryCountBeyondLine: 1 });
    expect((await remove(m.a1, 'REGENERATE_MEMORIES', unasked)).body).toMatchObject({ success: true, memoriesDeleted: 0, memoryRegenerateFailed: true });
    expect(await linesOf(chatId)).not.toContain(m.a1);
    expect(left(memories)).toEqual(['own', 'other']);
  });

  describe('the answer covers what the person was warned of', () => {
    it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('another window made the line part of the turn before: %s asks again with the new number', async (action) => {
      const { chatId, m } = await say(['u0', 'a0', 'u1', 'a1', 'b1']);
      const memories = {
        before: await remember(chatId, m.a0, 'It rained.'), own: await remember(chatId, m.a1, 'The figs are ripe.'), other: await remember(chatId, m.b1, 'The gate was shut.'),
      };
      expect((await remove(m.a1)).body).toMatchObject({ memoryCount: 2, memoryCountBeyondLine: 1 });
      await remove(m.u1, 'KEEP_MEMORIES');

      expect((await remove(m.a1, action, { warnedOf: 1 })).body)
        .toMatchObject({ requiresConfirmation: true, memoryCount: 3, memoryCountBeyondLine: 2, savedAction: null });
      expect(await linesOf(chatId)).toContain(m.a1);
      expect(left(memories)).toEqual(['before', 'own', 'other']);

      expect((await remove(m.a1, action, { warnedOf: 2 })).body).toMatchObject({ success: true, memoriesDeleted: 3 });
      expect(await linesOf(chatId)).not.toContain(m.a1);
      expect(left(memories)).toEqual([]);
    });

    it('twenty memories written since the question are asked about before they go', async () => {
      const { chatId, m } = await say(['u1', 'a1', 'b1']);
      await remember(chatId, m.a1, 'The figs are ripe.');
      await remember(chatId, m.b1, 'The gate was shut.');
      expect((await remove(m.a1)).body).toMatchObject({ memoryCount: 2, memoryCountBeyondLine: 1 });
      for (let i = 0; i < 20; i++) await remember(chatId, m.b1, `Fig number ${i}.`);

      expect((await remove(m.a1, 'DELETE_MEMORIES', { warnedOf: 1 })).body).toMatchObject({ requiresConfirmation: true, memoryCount: 22, memoryCountBeyondLine: 21 });
      expect(textsOf(chatId)).toHaveLength(22);
      expect((await remove(m.a1, 'DELETE_MEMORIES', { warnedOf: 21 })).body).toMatchObject({ success: true, memoriesDeleted: 22 });
    });

    it.each([['as many as', 1], ['fewer than', 5], ['an untold number beside', undefined]])('acts at once on %s it was warned of', async (_how, warnedOf) => {
      const { chatId, m } = await say(['u1', 'a1', 'b1']);
      await remember(chatId, m.b1, 'The gate was shut.');
      expect((await remove(m.a1, 'DELETE_MEMORIES', { warnedOf })).body).toMatchObject({ success: true, memoriesDeleted: 1 });
    });

    it('more memories of the line itself need no second question', async () => {
      const { chatId, m } = await say(['u1', 'a1', 'b1']);
      for (const words of ['The figs are ripe.', 'The pears are not.']) await remember(chatId, m.a1, words);
      expect((await remove(m.a1, 'DELETE_MEMORIES', { warnedOf: 0 })).body).toMatchObject({ success: true, memoriesDeleted: 2 });
    });

    it.each(['-1', '1.5', 'many', ''])('refuses warnedOf=%s, and deletes nothing', async (warnedOf) => {
      const { chatId, m } = await say(['u1', 'a1']);
      expect((await remove(m.a1, 'DELETE_MEMORIES', { warnedOf })).status).toBe(400);
      expect(await linesOf(chatId)).toContain(m.a1);
    });

    it.each([
      ['a saved choice', { asked: false }],
      ['an answer', { warnedOf: 0 }],
    ])('what is written for another line after the count, before the line is gone, stays: %s', async (_what, how) => {
      const { chatId, m } = await say(['u1', 'a1', 'b1']);
      const memories: Record<string, string> = { own: await remember(chatId, m.a1, 'The figs are ripe.') };
      const chats = repos().chats;
      const deleteRows = chats.deleteMessagesByIds.bind(chats);
      const spy = jest.spyOn(chats, 'deleteMessagesByIds').mockImplementationOnce(async (...args) => {
        memories.lateOther = await remember(chatId, m.b1, 'The gate was shut.');
        memories.lateOwn = await remember(chatId, m.a1, 'The pears are not.');
        return deleteRows(...args);
      });
      const { body } = await remove(m.a1, 'DELETE_MEMORIES', how);
      spy.mockRestore();
      expect(body).toMatchObject({ success: true, memoriesDeleted: 2 });
      expect(left(memories)).toEqual(['lateOther']);
    });
  });

  it('"Always keep" never asks', async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1']);
    const memories = { other: await remember(chatId, m.b1, 'The figs are ripe.') };
    expect((await remove(m.a1, 'KEEP_MEMORIES', unasked)).body).toMatchObject({ success: true, memoriesDeleted: 0 });
    expect(left(memories)).toEqual(['other']);
  });
});

/** The owner's second rulings of 2027-01-01. */
const saveChoice = (memoryCascadePreferences: Record<string, unknown>) => updateInstanceSettings({ memoryCascadePreferences } as never);
const forgetChoices = () => saveChoice({
  onMessageDelete: 'ASK_EVERY_TIME', onSwipeRegenerate: 'ASK_EVERY_TIME', onMessageDeleteCoversTurn: false, onSwipeRegenerateCoversTurn: false,
});

describe('a saved choice is followed without asking, once the person was told that it covers the whole turn', () => {
  const unasked = { asked: false };
  afterEach(forgetChoices);

  const turn = async () => {
    const { chatId, m } = await say(['u1', 'a1', 'b1']);
    const memories = { own: await remember(chatId, m.a1, 'The figs are ripe.'), other: await remember(chatId, m.b1, 'It rained.') };
    return { chatId, m, memories };
  };

  it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('%s, saved with the mark, takes the turn\'s memories at once', async (onMessageDelete) => {
    await saveChoice({ onMessageDelete, onMessageDeleteCoversTurn: true });
    const { chatId, m, memories } = await turn();
    expect((await remove(m.a1, onMessageDelete, unasked)).body).toMatchObject({ success: true, memoriesDeleted: 2 });
    expect(await linesOf(chatId)).not.toContain(m.a1);
    expect(left(memories)).toEqual([]);
  });

  it.each([
    ['one saved before there was a mark', { onMessageDelete: 'DELETE_MEMORIES' }],
    ['one that is no longer the saved one', { onMessageDelete: 'REGENERATE_MEMORIES', onMessageDeleteCoversTurn: true }],
    ['one saved for a regenerate', { onSwipeRegenerate: 'DELETE_MEMORIES', onSwipeRegenerateCoversTurn: true }],
  ])('%s is asked about, and nothing goes', async (_what, stored) => {
    await saveChoice(stored);
    const { chatId, m, memories } = await turn();
    expect((await remove(m.a1, 'DELETE_MEMORIES', unasked)).body)
      .toMatchObject({ requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 1, savedAction: 'DELETE_MEMORIES' });
    expect(await linesOf(chatId)).toContain(m.a1);
    expect(left(memories)).toEqual(['own', 'other']);
  });

  it('a damaged setting is no permission: the person is asked', async () => {
    await saveChoice({ onMessageDelete: 'DELETE_MEMORIES', onMessageDeleteCoversTurn: true });
    const { m } = await turn();
    const db = getRawDatabase()!;
    const row = db.prepare(`SELECT value FROM instance_settings WHERE key = 'memoryCascadePreferences'`).get() as { value: string };
    db.prepare(`UPDATE instance_settings SET value = '{"onMessageDelete":"SHRED"}' WHERE key = 'memoryCascadePreferences'`).run();
    const { body } = await remove(m.a1, 'DELETE_MEMORIES', unasked);
    db.prepare(`UPDATE instance_settings SET value = ? WHERE key = 'memoryCascadePreferences'`).run(row.value);
    expect(body).toMatchObject({ requiresConfirmation: true });
  });
});

describe('deleting the line that opened a turn takes the memories of the replies it leaves', () => {
  it.each([['with words', 'say-u2'], ['of pictures alone', '']])('an opener %s', async (_what, content) => {
    const { chatId, m } = await say(['u1', 'a1', { name: 'u2', content }, 'a2', 'b2', 'u3', 'a3']);
    const memories = {
      before: await remember(chatId, m.a1, 'The gate was shut.'),
      first: await remember(chatId, m.a2, 'The figs are ripe.'),
      second: await remember(chatId, m.b2, 'It rained.', { characterId: holders[1] }),
      byHand: await remember(chatId, m.b2, 'Ask about the glass.', { source: 'MANUAL' }),
      after: await remember(chatId, m.a3, 'The lamp is lit.'),
    };
    expect((await remove(m.u2)).body).toMatchObject({ requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 2 });
    expect((await remove(m.u2, 'DELETE_MEMORIES', { warnedOf: 2 })).body).toMatchObject({ success: true, memoriesDeleted: 2, memoryJobId: null });
    expect(await linesOf(chatId)).toEqual([m.u1, m.a1, m.a2, m.b2, m.u3, m.a3]);
    expect(left(memories)).toEqual(['before', 'byHand', 'after']);
  });
});

/** A regenerate asks as a delete does, by both its ways. */
describe.each([
  ['a regenerate', (_chatId: string, id: string, query: string) =>
    (POST as unknown as (req: Request, ctx: unknown) => Promise<Response>)(
      new Request(`http://localhost/api/v1/messages/${id}?action=swipe&stream=1${query}`, { method: 'POST' }), { params: Promise.resolve({ id }) })],
  ['"Try uncensored"', (chatId: string, id: string, query: string) =>
    (POST_IN_CHAT as unknown as (req: Request, ctx: unknown) => Promise<Response>)(
      new Request(`http://localhost/api/v1/chats/${chatId}/messages/${id}?action=retry-uncensored&stream=1${query}`, { method: 'POST' }),
      { params: Promise.resolve({ id: chatId, messageId: id }) })],
])('%s asks as a delete does', (_what, roll) => {
  afterEach(forgetChoices);
  const answer = (action: string, warnedOf: number) => `&memoryAction=${action}&skipConfirmation=true&warnedOf=${warnedOf}`;
  const turn = async (options?: { profile?: boolean }) => {
    const { chatId, m } = await say(['u1', 'a1', 'b1'], options);
    const memories = { own: await remember(chatId, m.a1, 'The figs are ripe.'), other: await remember(chatId, m.b1, 'It rained.') };
    return { chatId, m, memories };
  };
  /** The frames of a re-roll that ran. */
  const ran = async (res: Response) => {
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const text = await res.text();
    expect(text).toContain('"kind":"swipeDone"');
    return text;
  };

  it('with the same numbers, and generates nothing until it is answered', async () => {
    const { chatId, m, memories } = await turn();
    const asked = await roll(chatId, m.a1, '');
    expect(asked.status).toBe(200);
    const { rereadable: _r, messageIds, ...numbers } = await asked.json();
    const { rereadable: _d, messageIds: _ids, ...ofDelete } = (await remove(m.a1)).body;
    expect(numbers).toEqual(ofDelete);
    expect(numbers).toMatchObject({ requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 1, savedAction: null });
    expect(messageIds).toEqual([m.a1]);
    expect(await linesOf(chatId)).toHaveLength(3);
    expect(left(memories)).toEqual(['own', 'other']);

    await remember(chatId, m.b1, 'The gate was shut.');
    expect(await (await roll(chatId, m.a1, answer('REGENERATE_MEMORIES', 1))).json())
      .toMatchObject({ requiresConfirmation: true, memoryCount: 3, memoryCountBeyondLine: 2, savedAction: null });
    expect(await linesOf(chatId)).toHaveLength(3);

    await ran(await roll(chatId, m.a1, answer('REGENERATE_MEMORIES', 2)));
    expect(await linesOf(chatId)).toHaveLength(4);
    expect(textsOf(chatId)).toEqual([]);
    expect(rereads(chatId)).toHaveLength(1);
    expect(rereads(chatId)[0].reread).toMatchObject({ reason: 'swipe-regenerate' });
    expect(rereads(chatId)[0].reread!.messageIds).toContain(m.a1);
  });

  it('"Keep" leaves the memories and reads nothing', async () => {
    const { chatId, m, memories } = await turn();
    await ran(await roll(chatId, m.a1, answer('KEEP_MEMORIES', 1)));
    expect(await linesOf(chatId)).toHaveLength(4);
    expect(left(memories)).toEqual(['own', 'other']);
    expect(rereads(chatId)).toEqual([]);
  });

  it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('a saved %s with the mark goes at once; without it, it is asked about', async (onSwipeRegenerate) => {
    const { chatId, m, memories } = await turn();
    await saveChoice({ onSwipeRegenerate });
    expect(await (await roll(chatId, m.a1, `&memoryAction=${onSwipeRegenerate}`)).json())
      .toMatchObject({ requiresConfirmation: true, savedAction: 'REGENERATE_MEMORIES' });
    expect(left(memories)).toEqual(['own', 'other']);

    await saveChoice({ onSwipeRegenerate, onSwipeRegenerateCoversTurn: true });
    await ran(await roll(chatId, m.a1, `&memoryAction=${onSwipeRegenerate}`));
    expect(left(memories)).toEqual([]);
    expect(rereads(chatId)).toHaveLength(1);
  });

  it('with no memories it asks nothing, and the new line is read', async () => {
    const { chatId, m } = await say(['u1', 'a1']);
    await ran(await roll(chatId, m.a1, ''));
    expect(rereads(chatId)).toHaveLength(1);
    await runWaiting(chatId);
    expect(calls.flatMap((call) => call.read)).toContain('anew');
    expect(calls.flatMap((call) => call.read)).not.toContain('a1');
  });

  it('with no profile to read the turn again, the memories stay, as on a delete, and it says so', async () => {
    const { chatId, m, memories } = await turn({ profile: false });
    expect(await ran(await roll(chatId, m.a1, answer('REGENERATE_MEMORIES', 1)))).toContain('"memoryTrouble":"not-reread"');
    expect(left(memories)).toEqual(['own', 'other']);
    expect(rereads(chatId)).toEqual([]);
  });

  it('a memory written by hand for the line stays, and is not counted', async () => {
    const { chatId, m, memories } = await turn();
    const byHand = { byHand: await remember(chatId, m.a1, 'Ask about the glass.', { source: 'MANUAL' }) };
    expect(await (await roll(chatId, m.a1, '')).json()).toMatchObject({ memoryCount: 2 });
    await ran(await roll(chatId, m.a1, answer('REGENERATE_MEMORIES', 1)));
    expect(left({ ...memories, ...byHand })).toEqual(['byHand']);
  });

  it('a second re-roll has every version in hand', async () => {
    const { chatId, m } = await say(['u1', { name: 'a1', swipeGroupId: 'g', swipeIndex: 0 }, { name: 'a2', swipeGroupId: 'g', swipeIndex: 1 }]);
    const memories = { old: await remember(chatId, m.a1, 'The figs are ripe.'), newer: await remember(chatId, m.a2, 'The figs are green.') };
    expect(await (await roll(chatId, m.a2, '')).json()).toMatchObject({ memoryCount: 2, memoryCountBeyondLine: 0 });
    await ran(await roll(chatId, m.a2, answer('REGENERATE_MEMORIES', 0)));
    expect(left(memories)).toEqual([]);
  });

  it('a line of an autonomous room is asked about for its own turn', async () => {
    const { chatId, m } = await say(['a1', 'b1', 'a2'], { chatType: 'autonomous' });
    const memories = { before: await remember(chatId, m.a1, 'It rained.'), own: await remember(chatId, m.b1, 'The figs are ripe.') };
    expect(await (await roll(chatId, m.b1, '')).json()).toMatchObject({ memoryCount: 1, memoryCountBeyondLine: 0 });
    await ran(await roll(chatId, m.b1, answer('REGENERATE_MEMORIES', 0)));
    expect(left(memories)).toEqual(['before']);
  });

  it.each(['&memoryAction=SHRED', '&memoryAction=DELETE_MEMORIES&warnedOf=many'])('refuses %s, and generates nothing', async (query) => {
    const { chatId, m } = await turn();
    expect((await roll(chatId, m.a1, query)).status).toBe(400);
    expect(await linesOf(chatId)).toHaveLength(3);
  });

  it('memories that cannot be read are an error, not "none"', async () => {
    const { chatId, m } = await turn();
    const db = getRawDatabase()!;
    db.exec('ALTER TABLE memories RENAME TO memories_away');
    const res = await roll(chatId, m.a1, '').finally(() => db.exec('ALTER TABLE memories_away RENAME TO memories'));
    expect(res.status).toBe(500);
    expect(await linesOf(chatId)).toHaveLength(3);
  });
});
