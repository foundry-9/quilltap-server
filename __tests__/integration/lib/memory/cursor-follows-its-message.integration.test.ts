/**
 * A chat's extraction cursors follow the messages they name (#1122). A cursor
 * naming a message the passes no longer see counts as none, so deleting or
 * regenerating the last line read made the whole chat be read, and remembered,
 * again. The cursor now steps back to the nearest message that stays, or goes
 * to the regenerated version.
 *
 * A turn's job places its cursor, and notes what it read, when it completes;
 * a message can go before then (#1127). And the turn cursor never vouches for an
 * unread turn that a deletion joined to its own (#1125).
 *
 * A real instance with a stubbed model that records the lines it is shown. The
 * job child is its real repository proxy; its writes are held, then applied by
 * the real dispatcher.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

jest.mock('@/lib/process/runtime', () => {
  const { AsyncLocalStorage } = require('node:async_hooks');
  const side = new AsyncLocalStorage();
  return {
    ...jest.requireActual('@/lib/process/runtime'),
    side,
    isJobChild: () => side.getStore() === 'child',
  };
});
// Loaded at the first call: the factory and the repositories import each other.
jest.mock('@/lib/repositories/factory', () => {
  const actual = () => jest.requireActual('@/lib/repositories/factory');
  return {
    getRepositories: () => require('@/lib/process/runtime').isJobChild()
      ? require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy()
      : actual().getRepositories(),
    getRepositoriesSafe: () => actual().getRepositoriesSafe(),
    _resetRepositoriesForTesting: () => actual()._resetRepositoriesForTesting(),
  };
});
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({
  callHost: jest.fn((method: string, ...args: unknown[]) => require('@/lib/process/runtime').side.run('parent', async () => {
    const { dispatchHostRpc } = require('@/lib/background-jobs/host/host-rpc-dispatcher');
    const answer = await dispatchHostRpc({ type: 'host-rpc', requestId: 'r', method, args });
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result;
  })),
}));
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}));
jest.mock('@/lib/services/commonplace-notifications/relevant-conversations-refresh', () => ({
  refreshRelevantConversationsOnFold: jest.fn(),
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import * as runtime from '@/lib/process/runtime';
import { getRepositories } from '@/lib/repositories/factory';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import { flushPendingWrites, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction';
import { handleContextSummary } from '@/lib/background-jobs/handlers/context-summary';
import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary';
import {
  buildExtractionContext,
  liveCursorStore,
  runFoldCatchup,
  runFoldPass,
  runTurnExtraction,
} from '@/lib/memory/extraction';
import { PRIOR_TURN_CONTEXT_HEADING } from '@/lib/memory/extraction/window';
import { summaryReaders } from '@/lib/chat/context/seat-reach';
import type { ExtractionCursorPass } from '@/lib/schemas/memory-extraction-cursor.types';

const side = (runtime as unknown as { side: { run<T>(where: 'parent' | 'child', work: () => T): T } }).side;

let instance: RealInstance;
let profileId: string;
let odalys: string;
let bertram: string;
let sybil: string;
const repos = () => getRepositories();

/** The memory calls made: the lines read, and the lines given as context only. */
let asked: Array<{ task: string; lines: string[]; context: string[] }>;
/** Counted over the whole file, so no answer or vector matches another test's. */
let answers = 0;
let texts = 0;
/** What happens in the parent while the next memory call is out; once. */
let duringCall: (() => Promise<unknown>) | null;
/** Whether every memory call times out. */
let callsLost: boolean;

beforeAll(async () => {
  instance = await startRealInstance('cursor-follows-message');
  profileId = (await repos().connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true, isDefault: true,
  } as any)).id;
  odalys = (await repos().characters.create({ name: 'Odalys' } as any)).id;
  bertram = (await repos().characters.create({ name: 'Bertram' } as any)).id;
  sybil = (await repos().characters.create({ name: 'Sybil' } as any)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

const linesIn = (text: string) => [...new Set([...text.matchAll(/say-([a-z]+\d+)/g)].map((m) => m[1]))];

beforeEach(() => {
  asked = [];
  duringCall = null;
  callsLost = false;
  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
    const embedding = new Float32Array(1024);
    embedding[texts++] = 1;
    return { embedding, model: 'm', dimensions: 1024, provider: 'TEST' } as never;
  });
  jest.mocked(executeCheapLLMTask).mockImplementation(async (_sel, messages, _user, parse, task) => {
    const n = ++answers;
    const answer = (raw: string) => ({ success: true, result: (parse as (raw: string) => unknown)(raw) }) as never;
    if (task === 'fold-chat-summary') return answer(`The letters, told for the ${n}th time.`);
    if (task === 'title-from-summary') return answer('The Letters');
    if (!['fold-episode-extraction', 'memory-extraction-other', 'memory-extraction-self'].includes(task as string)) {
      return { success: false, error: 'not asked for here' } as never;
    }
    const text = messages.map((m) => m.content).join('\n');
    const priorAt = text.indexOf(PRIOR_TURN_CONTEXT_HEADING);
    const materialAt = priorAt === -1 ? 0 : text.lastIndexOf('TURN TRANSCRIPT');
    asked.push({
      task: task as string,
      lines: linesIn(text.slice(materialAt)),
      context: priorAt === -1 ? [] : linesIn(text.slice(priorAt, materialAt)),
    });
    const change = duringCall;
    duringCall = null;
    if (change) await side.run('parent', change);
    if (callsLost) return { success: false, error: 'timed out', timedOut: true } as never;
    const words = `Telling ${n}: the letters went by sea.`;
    return answer(JSON.stringify([
      { subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, entities: [] },
    ]));
  });
});

let chatId: string;
let ids: Record<string, string>;
let seats: Array<{ id: string }>;
/** The time of the next line, a second after the last. */
let clock: number;
const at = () => new Date(clock += 1000).toISOString();

async function newChat(turns: number, chatType: 'salon' | 'autonomous' = 'salon'): Promise<void> {
  clock = Date.now() - 3_600_000;
  const now = at();
  const seat = (characterId: string, displayOrder: number, extra: object) => ({
    id: crypto.randomUUID(), type: 'CHARACTER', characterId, displayOrder, isActive: true, hasHistoryAccess: true,
    createdAt: now, updatedAt: now, ...extra,
  });
  seats = [
    seat(odalys, 0, { controlledBy: 'user' }),
    seat(bertram, 1, { controlledBy: 'llm', connectionProfileId: profileId }),
    seat(sybil, 2, { controlledBy: 'llm', connectionProfileId: profileId }),
  ];
  chatId = (await repos().chats.create({ title: 'Untitled', chatType, participants: seats, tags: [], contextSummary: null } as any)).id;
  ids = {};
  for (let n = 1; n <= turns; n++) await say(`u${n}`, `b${n}`);
}

/** Lines `u<n>` by Odalys, `b<n>` by Bertram, `s<n>` by Sybil; `staff<n>` is a staff row. */
async function say(...names: string[]): Promise<void> {
  for (const name of names) {
    ids[name] = crypto.randomUUID();
    const staff = name.startsWith('staff');
    await repos().chats.addMessage(chatId, {
      type: 'message', id: ids[name], role: name[0] === 'u' ? 'USER' : 'ASSISTANT', content: `say-${name}`,
      participantId: staff ? null : seats['ubs'.indexOf(name[0])].id,
      ...(staff ? { systemSender: 'librarian' } : {}),
      createdAt: at(), attachments: [],
    } as any);
  }
}

/** File `next` as the regenerated version of `name`, as the regenerate service does. */
async function regenerate(name: string, next: string): Promise<void> {
  const old = (await repos().chats.getMessages(chatId)).find((m) => m.id === ids[name]) as any;
  const swipeGroupId = old.swipeGroupId ?? `swipe-${old.id}`;
  if (!old.swipeGroupId) await repos().chats.updateMessage(chatId, old.id, { swipeGroupId, swipeIndex: 0 } as any);
  ids[next] = crypto.randomUUID();
  await repos().chats.addMessage(chatId, {
    ...old, id: ids[next], content: `say-${next}`, swipeGroupId, swipeIndex: (old.swipeIndex ?? 0) + 1,
  });
  await repos().memoryExtractionCursors.updateForSwipeGroup(chatId, swipeGroupId);
}

const remove = (...names: string[]) => repos().chats.deleteMessagesByIds(chatId, names.map((n) => ids[n]));
const cursor = async (pass: ExtractionCursorPass) => {
  const id = await repos().memoryExtractionCursors.findCursor(chatId, pass);
  return id === null ? null : Object.entries(ids).find(([, v]) => v === id)?.[0] ?? id;
};
const setCursor = (pass: ExtractionCursorPass, name: string) => repos().memoryExtractionCursors.setCursor(chatId, pass, ids[name]);
const context = () => buildExtractionContext(chatId, 'user-1', { connectionProfileId: profileId, summaryReaders });
const catchUp = async (pass: 'other-fold' | 'episode-fold' = 'other-fold') => runFoldCatchup(await context(), pass, { ignoreIdle: true });
const summaryJob = () => handleContextSummary({
  id: 'job-1', type: 'CONTEXT_SUMMARY', payload: { chatId, connectionProfileId: profileId }, priority: 400,
} as never);
const read = (task?: string) => [...new Set(asked.filter((c) => !task || c.task === task).flatMap((c) => c.lines))].sort();

describe('the other-fold catch-up reads only what is new', () => {
  it('after the last message it read was deleted', async () => {
    await newChat(4);
    await catchUp();
    expect(read()).toHaveLength(8);
    expect(await cursor('other-fold')).toBe('b4');

    asked = [];
    await remove('b4');
    expect(await cursor('other-fold')).toBe('u4');
    await say('b5', 'u5');
    await catchUp();
    expect(read()).toEqual(['b5', 'u5']);
  });

  it('after the last reply it read was regenerated, twice', async () => {
    await newChat(4);
    await catchUp();
    asked = [];
    await regenerate('b4', 'b41');
    await regenerate('b41', 'b42');
    expect(await cursor('other-fold')).toBe('b42');
    expect(await catchUp()).toMatchObject({ skippedReason: 'behind-cursor' });
    await say('u5', 'b5');
    await catchUp();
    expect(read()).toEqual(['b5', 'u5']);
  });

  it('after a new summary swept the whisper it had read through', async () => {
    await newChat(12);
    await summaryJob();
    const last = async () => (await repos().chats.getMessages(chatId)).filter((m) => m.type === 'message').at(-1) as any;
    const whisper = await last();
    expect(whisper).toMatchObject({ systemSender: 'librarian' });
    await catchUp();
    expect(await cursor('other-fold')).toBe(whisper.id);

    // The whisper carries the real time; what follows is said after it.
    clock = Date.parse(whisper.createdAt);
    for (let n = 13; n <= 24; n++) await say(`u${n}`, `b${n}`);
    asked = [];
    await summaryJob();
    const rows = await repos().chats.getMessages(chatId);
    expect(rows.some((m) => m.id === whisper.id)).toBe(false);
    expect(await cursor('other-fold')).toBe('b12');
    await catchUp();

    const newLines = Array.from({ length: 12 }, (_, i) => [`b${i + 13}`, `u${i + 13}`]).flat().sort();
    expect(read('memory-extraction-other')).toEqual(newLines);
  });
});

it('a summary rebuilt after its last message was deleted does not have its episodes read again', async () => {
  await newChat(12);
  await summaryJob();
  const end = (await cursor('episode-fold'))!;
  const n = Number(end.slice(1));
  expect(end).toBe(`b${n}`);
  asked = [];

  await remove(end);
  expect(await invalidateContextSummaryIfMessageCovered(chatId, [ids[end]])).toBe(true);
  expect(await cursor('episode-fold')).toBe(`u${n}`);
  await summaryJob();

  expect((await repos().chats.findById(chatId))!.contextSummary).toMatch(/^The letters/);
  expect(read('fold-episode-extraction').filter((line) => Number(line.slice(1)) <= n)).toEqual([]);
});

it('a stretch left unread before a fold is still read when the cursor\'s message is deleted', async () => {
  await newChat(8);
  await setCursor('other-fold', 'b2');
  await remove('b2');

  const ctx = await context();
  const window = (await ctx.messages()).filter((m) => ['u6', 'b6', 'u7', 'b7'].some((name) => ids[name] === m.id));
  await runFoldPass(ctx, 'other-fold', { windowMessages: window });

  expect(read()).toEqual(['b3', 'b4', 'b5', 'b6', 'b7', 'u3', 'u4', 'u5', 'u6', 'u7']);
  expect(await cursor('other-fold')).toBe('b7');
});

describe.each<ExtractionCursorPass>(['other-fold', 'episode-fold', 'turn'])('deleting messages moves the %s cursor', (pass) => {
  beforeEach(() => newChat(3));

  // The turn cursor vouches for its own turn only, so it never steps past the opener.
  const before = (name: string) => (pass === 'turn' ? null : name);

  it('to the nearest message that stays when several go at once', async () => {
    await say('s3', 'staff3');
    await setCursor(pass, 'staff3');
    expect(await remove('b1', 'staff3', 's3')).toBe(3);
    expect(await cursor(pass)).toBe('b3');
  });

  it('into the turn before when the opener goes too, unless it is the turn cursor', async () => {
    await setCursor(pass, 'b2');
    expect(await remove('b3', 'b2', 'u2')).toBe(3);
    expect(await cursor(pass)).toBe(before('b1'));
  });

  it('past a whole swipe group, and to the version that stands of another', async () => {
    await regenerate('b1', 'b11');
    await regenerate('b2', 'b21');
    await setCursor(pass, 'b21');
    await remove('b2', 'b21');
    expect(await cursor(pass)).toBe('u2');
    await remove('u2');
    expect(await cursor(pass)).toBe(before('b11'));
  });

  it('nowhere when nothing before it stays: it is cleared', async () => {
    await setCursor(pass, 'b1');
    await remove('u1', 'b1');
    expect(await cursor(pass)).toBeNull();
  });

  it('not at all when no cursor names one of them', async () => {
    await setCursor(pass, 'b2');
    const row = () => repos().memoryExtractionCursors.findByChatId(chatId);
    const unmoved = await row();
    await remove('b1', 'u3');
    expect(await row()).toEqual(unmoved);
  });
});

describe('a cursor set just as its message changes', () => {
  beforeEach(() => newChat(3));

  it('goes to the version that replaced a line regenerated while it was read', async () => {
    await regenerate('b2', 'b21');
    expect(await liveCursorStore(chatId).advance('other-fold', ids.b2, [ids.u2, ids.b2])).toBe(ids.b21);
    await liveCursorStore(chatId).advance('turn', ids.b2);
    expect(await cursor('other-fold')).toBe('b21');
    expect(await cursor('turn')).toBe('b21');
  });

  it('is placed again when the message goes between the look and the write', async () => {
    const cursors = repos().memoryExtractionCursors;
    const find = cursors.findCursor.bind(cursors);
    const spy = jest.spyOn(cursors, 'findCursor').mockImplementationOnce(async (...args) => {
      const current = await find(...args);
      await remove('b2');
      return current;
    });
    try {
      expect(await liveCursorStore(chatId).advance('episode-fold', ids.b2, [ids.u2, ids.b2])).toBe(ids.u2);
    } finally {
      spy.mockRestore();
    }
    expect(await cursor('episode-fold')).toBe('u2');
  });
});

describe('a turn taken up again after the reply its cursor names was deleted', () => {
  const extract = async () => runTurnExtraction(await context(), { turnOpenerMessageId: ids.u2 });

  it.each([
    ['another reply stays before it', ['u2', 'b2', 's2'], 's2', 'b2'],
    ['a staff row stays before it', ['u2', 'b2', 'staff2', 's2'], 's2', 'staff2'],
    ['only the opener stays before it', ['u2', 's2'], 's2', 'u2'],
  ])('reads only the new line when %s', async (_case, lines, gone, stands) => {
    await newChat(1);
    await say(...lines);
    await extract();
    expect(await cursor('turn')).toBe(gone);
    asked = [];

    await remove(gone);
    expect(await cursor('turn')).toBe(stands);
    await say('b3');
    await extract();

    const self = asked.filter((c) => c.task === 'memory-extraction-self');
    expect(self).toHaveLength(1);
    expect(self[0].lines).toEqual(['b3']);
    expect(self[0].context).toEqual(lines.filter((l) => l !== gone && !l.startsWith('staff')));
    expect(await cursor('turn')).toBe('b3');
  });

  it('reads nothing when no line was added', async () => {
    await newChat(1);
    await say('u2', 'b2', 'staff2', 's2');
    await extract();
    asked = [];
    await remove('s2');
    expect(await extract()).toMatchObject({ hadContributions: false });
    expect(asked).toEqual([]);
  });

  it('reads the next turn whole when the turn the cursor stood in was deleted', async () => {
    await newChat(1);
    await say('u2', 'b2');
    await extract();
    await remove('u2', 'b2');
    expect(await cursor('turn')).toBeNull();
    asked = [];
    await say('u2', 'b3');
    await extract();
    expect(asked.filter((c) => c.task === 'memory-extraction-self').map((c) => c.lines)).toEqual([['u2', 'b3'], ['u2', 'b3']]);
  });
});

// Only the jobs of one turn wait for each other: a later turn can be read, and
// take the cursor, while an earlier one's job waits for its retry.
describe('an earlier turn whose job runs after the later turn was read and deleted', () => {
  const extract = async (opener: string, readThrough: string | null) => {
    asked = [];
    await runTurnExtraction(await context(), {
      turnOpenerMessageId: ids[opener],
      earlierReadThrough: async () => (readThrough ? ids[readThrough] : null),
    });
    return asked.filter((c) => c.task === 'memory-extraction-self').map(({ lines, context: prior }) => ({ lines, prior }));
  };

  beforeEach(async () => {
    await newChat(3);
    await extract('u3', null);
    expect(await cursor('turn')).toBe('b3');
  });

  it.each([
    ['the reply, then its opener', [['b3'], ['u3']]],
    ['both at once', [['u3', 'b3']]],
  ])('is read whole when it never was (%s deleted)', async (_case, deletions) => {
    for (const names of deletions) await remove(...names);
    const calls = await extract('u2', null);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toEqual({ lines: ['u2', 'b2'], prior: [] });
    expect(await cursor('turn')).toBe('b2');
  });

  it('is read past what its own earlier job read when it is continued', async () => {
    await remove('b3');
    await remove('u3');
    await say('s2');
    expect(await extract('u2', 'b2')).toEqual([{ lines: ['s2'], prior: ['u2', 'b2'] }]);
    expect(await cursor('turn')).toBe('s2');
  });
});

/** The lines each self pass was given as material and as context, without repeats. */
const selfReads = () => {
  const calls = asked.filter((c) => c.task === 'memory-extraction-self').map(({ lines, context: prior }) => ({ lines, prior }));
  return [...new Map(calls.map((c) => [JSON.stringify(c), c])).values()];
};

/** A stored extraction job of a turn, as the queue has it. */
async function turnJob(opener: string | null, extra: Record<string, unknown> = {}, payload: Record<string, unknown> = {}) {
  return repos().backgroundJobs.create({
    type: 'MEMORY_EXTRACTION', status: 'PROCESSING', priority: 200, attempts: 1, maxAttempts: 3, lastError: null,
    scheduledAt: at(), startedAt: at(), completedAt: null,
    payload: { chatId, turnOpenerMessageId: opener && ids[opener], connectionProfileId: profileId, ...payload },
    ...extra,
  } as any);
}

/** Run a job to its end as the queue does, in the parent. */
async function runJob(job: Awaited<ReturnType<typeof turnJob>>): Promise<void> {
  asked = [];
  await repos().backgroundJobs.update(job.id, { status: 'PROCESSING' } as any);
  await handleMemoryExtraction(job);
  await repos().backgroundJobs.markCompleted(job.id);
}

/** Run a job in the job child, let `beforeApply` happen in the parent, then apply its writes there. */
async function runJobInChild(job: Awaited<ReturnType<typeof turnJob>>, beforeApply: () => Promise<unknown> = async () => undefined): Promise<void> {
  asked = [];
  const writes = await side.run('child', () => runWithJobScope(job.id, async () => {
    await handleMemoryExtraction(job);
    return flushPendingWrites();
  }));
  expect(writes.map((w) => w.method)).toContain('memoryExtractionCursors.setCursor');
  await beforeApply();
  // As it crosses the IPC channel.
  await applyWritesUnsafe(job.id, structuredClone(writes), 'MEMORY_EXTRACTION', chatId);
  await repos().backgroundJobs.markCompleted(job.id);
}

describe('a line deleted while the job that reads it runs (#1127)', () => {
  const extract = async () => {
    asked = [];
    await runTurnExtraction(await context(), { turnOpenerMessageId: ids.u2 });
  };

  it.each([
    ['the reply before it', ['u2', 'b2', 's2'], 's2', 'b2'],
    ['the opener, when nothing else is left', ['u2', 'b2'], 'b2', 'u2'],
  ])('leaves the turn cursor on %s', async (_case, lines, gone, stands) => {
    await newChat(1);
    await say(...lines);
    duringCall = () => remove(gone);
    await extract();
    expect(await cursor('turn')).toBe(stands);

    await say('s3');
    await extract();
    expect(selfReads()).toEqual([{ lines: ['s3'], prior: lines.filter((l) => l !== gone) }]);
    expect(await cursor('turn')).toBe('s3');
  });

  it.each([
    ['while the model answers', true],
    ['before the held writes are applied', false],
  ])('does so through the job child\'s buffered writes too (%s)', async (_case, inCall) => {
    await newChat(1);
    await say('u2', 'b2', 's2');
    if (inCall) duringCall = () => remove('s2');
    await runJobInChild(await turnJob('u2'), async () => {
      expect(await cursor('turn')).toBeNull();
      if (!inCall) await remove('s2');
    });
    expect(await cursor('turn')).toBe('b2');

    await say('b3');
    await runJobInChild(await turnJob('u2'));
    expect(selfReads()).toEqual([{ lines: ['b3'], prior: ['u2', 'b2'] }]);
  });

  it('does not have a room without a user message read again from its start', async () => {
    await newChat(0, 'autonomous');
    await say('b1', 's1', 'b2', 's2');
    const anchored = (name: string) => turnJob(null, {}, { extractionAnchorMessageId: ids[name] });
    duringCall = () => remove('s2');
    await runJob(await anchored('s2'));
    expect(read()).toEqual(['b1', 'b2', 's1', 's2']);
    expect(await cursor('turn')).toBe('b2');

    await say('s3');
    await runJob(await anchored('s3'));
    expect(read()).toEqual(['s3']);
  });

  it('leaves the cursor when nothing the job read is left', async () => {
    await newChat(1);
    await runTurnExtraction(await context(), { turnOpenerMessageId: ids.u1 });
    expect(await cursor('turn')).toBe('b1');
    await say('u2', 'b2');
    duringCall = () => remove('u2', 'b2');
    await extract();
    expect(selfReads()).not.toEqual([]);
    expect(await cursor('turn')).toBe('b1');
  });

  it.each([['the last line read was deleted', true], ['it was not', false]])(
    'never moves back a cursor a later turn has moved on (%s)', async (_case, deleted) => {
      await newChat(1);
      await say('u2', 'b2', 's2');
      await runJobInChild(await turnJob('u2'), async () => {
        await say('u3', 'b3');
        await runTurnExtraction(await context(), { turnOpenerMessageId: ids.u3 });
        if (deleted) await remove('s2');
      });
      expect(await cursor('turn')).toBe('b3');
    });

  it('goes to the new version of a reply regenerated meanwhile', async () => {
    await newChat(1);
    await say('u2', 'b2', 's2');
    duringCall = () => regenerate('s2', 's21');
    await extract();
    expect(await cursor('turn')).toBe('s21');
    // The last line goes, and the one before it has a new version.
    await say('b3');
    duringCall = async () => { await regenerate('s21', 's22'); await remove('b3'); };
    await extract();
    expect(await cursor('turn')).toBe('s22');
  });

  it('moves nothing when the job fails', async () => {
    await newChat(1);
    await runTurnExtraction(await context(), { turnOpenerMessageId: ids.u1 });
    await say('u2', 'b2', 's2');
    callsLost = true;
    duringCall = () => remove('s2');
    const job = await turnJob('u2');
    await expect(side.run('child', () => runWithJobScope(job.id, () => handleMemoryExtraction(job)))).rejects.toThrow('timed out');
    expect(await cursor('turn')).toBe('b1');
  });

  it('does not vouch for an unread turn when it was the opener that went (#1125)', async () => {
    await newChat(2);
    const earlier = await turnJob('u1', { status: 'FAILED' });
    duringCall = () => remove('u2');
    await runTurnExtraction(await context(), { turnOpenerMessageId: ids.u2 });
    expect(await cursor('turn')).toBeNull();
    await runJob(earlier);
    expect(selfReads()).toEqual([{ lines: ['u1', 'b1', 'b2'], prior: [] }]);
  });
});

describe('what a finished job noted of its turn (#1127)', () => {
  it('outlives the last line it names, when the chat is rewound into the turn', async () => {
    await newChat(0);
    await say('u1', 'b1', 's1');
    await runJob(await turnJob('u1'));
    await say('u2', 'b2');
    await runJob(await turnJob('u2'));
    await remove('u2', 'b2');
    expect(await cursor('turn')).toBeNull();
    await remove('s1');
    await say('s3');
    await runJob(await turnJob('u1'));
    expect(selfReads()).toEqual([{ lines: ['s3'], prior: ['u1', 'b1'] }]);
  });

  it('is still read from a row that names only the last line', async () => {
    await newChat(2);
    await turnJob('u2', { status: 'COMPLETED' }, { readThroughMessageId: ids.b2 });
    await say('s2');
    await runJob(await turnJob('u2'));
    expect(selfReads()).toEqual([{ lines: ['s2'], prior: ['u2', 'b2'] }]);
  });
});

// Deleting a user message joins its turn to the one before.
describe('a turn joined to an earlier one by deleting its opener (#1125)', () => {
  const failed = { status: 'FAILED' };

  it.each([
    ['its opener alone', [['u3']], ['u2', 'b2', 'b3']],
    ['its opener, then its reply', [['u3'], ['b3']], ['u2', 'b2']],
    ['its opener and its last reply at once', [['u3', 's3']], ['u2', 'b2', 'b3']],
  ])('leaves the earlier turn to be read by its waiting job (%s deleted)', async (_case, deletions, lines) => {
    await newChat(2);
    await say('u3', 'b3', ...(deletions[0].includes('s3') ? ['s3'] : []));
    const waiting = await turnJob('u2', failed);
    await runJob(await turnJob('u3'));
    for (const names of deletions) await remove(...names);
    expect(await cursor('turn')).toBeNull();

    await runJob(waiting);
    expect(selfReads()).toEqual([{ lines, prior: [] }]);
    expect(await cursor('turn')).toBe(lines.at(-1));
  });

  it.each(['PENDING', 'PROCESSING'])('does so for a job that is %s', async (status) => {
    await newChat(3);
    await setCursor('turn', 'b3');
    await turnJob('u2', { status });
    await remove('u3');
    expect(await cursor('turn')).toBeNull();
  });

  it.each([['waiting', 1], ['out of attempts', 3]])('does so for a job paused while %s, which reads the turn once resumed', async (_case, attempts) => {
    await newChat(3);
    const paused = await turnJob('u2', { status: attempts === 1 ? 'PENDING' : 'FAILED', attempts });
    expect((await repos().backgroundJobs.pause(paused.id))?.status).toBe('PAUSED');
    await runJob(await turnJob('u3'));
    await remove('u3');
    expect(await cursor('turn')).toBeNull();

    await runJob((await repos().backgroundJobs.resume(paused.id))!);
    expect(selfReads()).toEqual([{ lines: ['u2', 'b2', 'b3'], prior: [] }]);
  });

  it('leaves a greeting to be read', async () => {
    await newChat(0);
    await say('b0', 'u1', 'b1');
    const waiting = await turnJob(null, failed);
    await runJob(await turnJob('u1'));
    await remove('u1');
    await runJob(waiting);
    expect(selfReads()).toEqual([{ lines: ['b0', 'b1'], prior: [] }]);
  });

  it('is not read again when the earlier turn was read already', async () => {
    await newChat(3);
    await runJob(await turnJob('u2'));
    await runJob(await turnJob('u3'));
    await remove('u3');
    expect(await cursor('turn')).toBe('b3');
    await say('s2');
    await runJob(await turnJob('u2'));
    expect(selfReads()).toEqual([{ lines: ['s2'], prior: ['u2', 'b2', 'b3'] }]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a job of another turn', () => turnJob('u1', failed)],
    ['a job with no attempt left', () => turnJob('u2', { status: 'FAILED', attempts: 3 })],
    ['a backfill, which reads its turn whole anyway', () => turnJob('u2', failed, { backfill: true })],
    ['a fold catch-up', () => turnJob('u2', failed, { pass: 'other-fold' })],
  ])('keeps the cursor when what waits is %s', async (_case, job) => {
    await newChat(3);
    await setCursor('turn', 'b3');
    await job();
    await remove('u3');
    expect(await cursor('turn')).toBe('b3');
  });

  it('keeps the cursor when a later turn\'s opener is deleted, and every fold cursor', async () => {
    await newChat(4);
    await turnJob('u3', failed);
    await turnJob('u2', failed);
    for (const pass of ['turn', 'other-fold', 'episode-fold'] as const) await setCursor(pass, 'b3');
    await remove('u4');
    expect(await cursor('turn')).toBe('b3');
    await remove('u3');
    expect(await cursor('turn')).toBeNull();
    expect(await cursor('other-fold')).toBe('b3');
    expect(await cursor('episode-fold')).toBe('b3');
  });
});
