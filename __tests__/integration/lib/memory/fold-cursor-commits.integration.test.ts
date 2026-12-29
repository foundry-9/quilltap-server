/**
 * How far a chat's fold passes have read it is recorded with the memories they
 * formed, not with the job that ran them (#1119). Admission commits at once; a
 * cursor held back with the job's other writes was unseen by a second fold in
 * the same job and dropped with a failed one, and the stretch was read, and
 * remembered, again.
 *
 * A real instance. The job child is its real repository proxy, whose reads do
 * not see the job's buffered writes, with the host-RPC joined to the real
 * dispatcher. The model words its answer differently on every call and no two
 * texts embed alike, so nothing but the cursor can keep a stretch from being
 * remembered twice.
 */

// --- Mocks (hoisted). A copy of __tests__/helpers/real-instance-mocks.ts with
// another factory, one that answers the job child's proxy inside a job.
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

// Which process a piece of work runs in follows the work, not the environment:
// a fold's two passes run together, and one's RPC must not make the other the parent.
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
    const { dispatchHostRpcUnsafe } = require('@/lib/background-jobs/host/host-rpc-dispatcher');
    const answer = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'r', method, args });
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
import { runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { handleContextSummary } from '@/lib/background-jobs/handlers/context-summary';
import {
  checkAndGenerateSummaryIfNeeded,
  invalidateContextSummaryIfMessageCovered,
  withdrawContextSummary,
} from '@/lib/chat/context-summary';
import { buildExtractionContext, liveCursorStore, runFoldPass } from '@/lib/memory/extraction';
import { summaryReaders } from '@/lib/chat/context/seat-reach';
import { getInstanceSettings } from '@/lib/instance-settings';

type Side = 'parent' | 'child';
const side = (runtime as unknown as { side: { run<T>(where: Side, work: () => T): T } }).side;
const inParent = <T>(work: () => Promise<T>) => side.run('parent', work);
/** One attempt of a job, all of whose buffered writes are dropped, as the parent drops a failed job's. */
const droppedJob = <T>(work: () => Promise<T>) => side.run('child', () => runWithJobScope('job-1', work));

let instance: RealInstance;
let profileId: string;
let odalys: string;
let bertram: string;
const repos = () => getRepositories();

/** The memory calls made, each with the lines it was shown. */
let asked: Array<{ task: string; lines: string[] }>;
/** Counted over the whole file, so no answer or vector matches another test's. */
let answers = 0;
let texts = 0;
/** What happens while the title call is out: the fold's last work, its memory passes done. */
let duringTitle: () => Promise<unknown>;
/** What happens while the summary call is out. */
let duringSummary: () => Promise<unknown>;
/** What happens while a memory call is out. */
let duringMemoryCall: () => Promise<unknown>;

beforeAll(async () => {
  instance = await startRealInstance('fold-cursor-commits');
  profileId = (await repos().connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true, isDefault: true,
  } as any)).id;
  odalys = (await repos().characters.create({ name: 'Odalys' } as any)).id;
  bertram = (await repos().characters.create({ name: 'Bertram' } as any)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(() => {
  asked = [];
  duringTitle = async () => undefined;
  duringSummary = async () => undefined;
  duringMemoryCall = async () => undefined;
  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
    const embedding = new Float32Array(256);
    embedding[texts++] = 1;
    return { embedding, model: 'm', dimensions: 256, provider: 'TEST' } as never;
  });
  jest.mocked(executeCheapLLMTask).mockImplementation(async (_sel, messages, _user, parse, task) => {
    const n = ++answers;
    const answer = (raw: string) => ({ success: true, result: (parse as (raw: string) => unknown)(raw) }) as never;
    if (task === 'fold-chat-summary') {
      await duringSummary();
      return answer(`The letters, told for the ${n}th time.`);
    }
    if (task === 'title-from-summary') {
      // The memory passes run beside this call; let them finish first.
      await passesDone();
      await duringTitle();
      return answer('The Letters');
    }
    if (task !== 'fold-episode-extraction' && task !== 'memory-extraction-other') return { success: false, error: 'not asked for here' } as never;
    const text = messages.map((m) => m.content).join('\n');
    asked.push({ task, lines: [...new Set([...text.matchAll(/say-([ub]\d+)/g)].map((m) => m[1]))] });
    await duringMemoryCall();
    const words = `Telling ${n}: the letters went by sea.`;
    return answer(JSON.stringify([
      { subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, entities: [] },
    ]));
  });
});

let chatId: string;
let ids: Record<string, string>;
const cursor = (pass: 'episode-fold' | 'other-fold') => inParent(() => repos().memoryExtractionCursors.findCursor(chatId, pass));

/** Wait until neither fold pass has written anything for a while. */
async function passesDone(): Promise<void> {
  let before = -1;
  for (let quiet = 0; quiet < 5;) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const now = asked.length + (await inParent(() => repos().memories.findByChatId(chatId))).length;
    quiet = now === before ? quiet + 1 : 0;
    before = now;
  }
}

/** Turns 1..count of two lines each, `u3` then `b3`. */
async function newChat(count: number, chatType: 'salon' | 'autonomous' = 'salon'): Promise<void> {
  const at = (minute: number) => new Date(Date.UTC(2026, 4, 1, 10, minute)).toISOString();
  const seat = (characterId: string, displayOrder: number, extra: object) => ({
    id: crypto.randomUUID(), type: 'CHARACTER', characterId, displayOrder, isActive: true, hasHistoryAccess: true,
    createdAt: at(0), updatedAt: at(0), ...extra,
  });
  const auto = chatType === 'autonomous';
  const seats = [
    seat(odalys, 0, auto ? { controlledBy: 'llm', connectionProfileId: profileId } : { controlledBy: 'user' }),
    seat(bertram, 1, { controlledBy: 'llm', connectionProfileId: profileId }),
  ];
  chatId = (await repos().chats.create({ title: 'Untitled', chatType, participants: seats, tags: [], contextSummary: null } as any)).id;
  ids = {};
  for (let i = 0; i < count * 2; i++) {
    const name = `${i % 2 ? 'b' : 'u'}${Math.floor(i / 2) + 1}`;
    ids[name] = crypto.randomUUID();
    await repos().chats.addMessage(chatId, {
      type: 'message', id: ids[name], role: i % 2 || auto ? 'ASSISTANT' : 'USER', content: `say-${name}`,
      participantId: seats[i % 2].id, createdAt: at(i + 1), attachments: [],
    } as any);
  }
}

const withdraw = () => inParent(async () => {
  await withdrawContextSummary((await repos().chats.findById(chatId))!, { resetFullRebuildTurn: false });
});
const summaryJob = () => handleContextSummary({
  id: 'job-1', type: 'CONTEXT_SUMMARY', payload: { chatId, connectionProfileId: profileId }, priority: 400,
} as never);

/** What each character took from the chat: one episode, and one thing about the other, each seen once. */
async function expectRememberedOnce(): Promise<void> {
  const rows = await repos().memories.findByChatId(chatId);
  const held = rows.map((m) => [m.characterId === odalys ? 'Odalys' : 'Bertram', m.kind, m.reinforcementCount]);
  expect(held.sort()).toEqual([
    ['Bertram', 'episodic', 1], ['Bertram', 'semantic', 1], ['Odalys', 'episodic', 1], ['Odalys', 'semantic', 1],
  ]);
}
const firstFive = Array.from({ length: 5 }, (_, i) => [`u${i + 1}`, `b${i + 1}`]).flat();

describe('a summary withdrawn while the job still works on what follows it', () => {
  it('is folded again without reading the stretch a second time', async () => {
    await newChat(12);
    const change = jest.fn()
      .mockImplementationOnce(() => inParent(async () => {
        await repos().chats.updateMessage(chatId, ids.u2, { content: 'say-u2, corrected' } as any);
        expect(await invalidateContextSummaryIfMessageCovered(chatId, [ids.u2])).toBe(true);
      }));
    duringTitle = change;

    await droppedJob(summaryJob);

    expect(change).toHaveBeenCalledTimes(2);
    // One episode call, and one for each observer; all from the first fold.
    expect(asked.map((c) => c.task).sort()).toEqual([
      'fold-episode-extraction', 'memory-extraction-other', 'memory-extraction-other',
    ]);
    for (const call of asked) expect(call.lines).toEqual(expect.arrayContaining(firstFive));
    await expectRememberedOnce();
    expect((await repos().chats.findById(chatId))!.contextSummary).toMatch(/^The letters/);
  });

  it('leaves the cursor when no fold was kept and the job fails, so the retry does not read the stretch again', async () => {
    await newChat(12);
    duringTitle = withdraw;
    let folds = 0;
    duringSummary = async () => {
      // The second and third folds are overtaken before they are stored.
      if (++folds > 1) await inParent(() => repos().chats.updateMessage(chatId, ids.u1, { content: `say-u1, draft ${folds}` } as any));
    };
    await expect(droppedJob(summaryJob)).rejects.toThrow('The chat kept changing');

    expect(folds).toBe(3);
    expect(await cursor('episode-fold')).toBe(ids.b5);
    expect(await cursor('other-fold')).toBe(ids.b5);
    const calls = asked.length;

    duringTitle = async () => undefined;
    duringSummary = async () => undefined;
    await droppedJob(summaryJob);
    expect(asked).toHaveLength(calls);
    await expectRememberedOnce();
  });

  it('asks nothing when the cursors already stand past the stretch', async () => {
    await newChat(12);
    for (const pass of ['episode-fold', 'other-fold'] as const) await repos().memoryExtractionCursors.setCursor(chatId, pass, ids.b7);
    duringTitle = jest.fn().mockImplementationOnce(withdraw);

    await droppedJob(summaryJob);

    expect(duringTitle).toHaveBeenCalledTimes(2);
    expect(asked).toEqual([]);
    expect(await cursor('episode-fold')).toBe(ids.b7);
    expect(await cursor('other-fold')).toBe(ids.b7);
  });
});

it('an autonomous room\'s next fold starts after what a failed turn\'s fold had read', async () => {
  await newChat(10, 'autonomous');
  // Inside the first stretch, so a fold that lost its place would read it again.
  for (const pass of ['episode-fold', 'other-fold'] as const) await repos().memoryExtractionCursors.setCursor(chatId, pass, ids.u1);
  const fold = () => droppedJob(async () => {
    const profile = (await repos().connections.findById(profileId))!;
    await checkAndGenerateSummaryIfNeeded(
      chatId, profile.provider, profile.modelName, 'user-1', profile, (await getInstanceSettings()).cheapLLMSettings, [profile], { awaitFold: true },
    );
  });

  await fold();
  const firstRead = new Set(asked.flatMap((c) => c.lines));
  expect(firstRead.size).toBeGreaterThan(0);
  await expectRememberedOnce();
  asked = [];
  await fold();

  const secondRead = new Set(asked.flatMap((c) => c.lines));
  expect(secondRead.size).toBeGreaterThan(0);
  expect([...secondRead].filter((line) => firstRead.has(line))).toEqual([]);
});

it('keeps an episode\'s links to its fragments when the job that made them fails', async () => {
  await newChat(12);
  const fragment = await repos().memories.create({
    characterId: bertram, aboutCharacterId: null, chatId, sourceMessageId: ids.b3, content: 'The harbour was shut.', summary: 'The harbour was shut.',
    keywords: [], tags: [], importance: 0.6, reinforcedImportance: 0.6, source: 'AUTO', embedding: new Float32Array(256).fill(1, 255),
  } as any);

  await droppedJob(summaryJob);

  const rows = await repos().memories.findByChatId(chatId);
  const episode = rows.find((m) => m.characterId === bertram && m.kind === 'episodic')!;
  expect(episode.relatedMemoryIds).toContain(fragment.id);
  expect(rows.find((m) => m.id === fragment.id)!.relatedMemoryIds).toEqual([episode.id]);
});

describe('moving a fold cursor', () => {
  beforeEach(() => newChat(3));
  const advance = (messageId: string, read: string[] = []) => liveCursorStore(chatId).advance('episode-fold', messageId, read);

  it.each<Side>(['parent', 'child'])('goes only forward in the chat\'s order (%s)', async (where) => {
    await side.run(where, () => runWithJobScope('job-1', async () => {
      await advance(ids.b2);
      await advance(ids.u1);
    }));
    expect(await cursor('episode-fold')).toBe(ids.b2);
    await side.run(where, () => runWithJobScope('job-1', () => advance(ids.u3)));
    expect(await cursor('episode-fold')).toBe(ids.u3);
  });

  it('stops at the furthest line still there when the last one read was deleted', async () => {
    await repos().chats.deleteMessagesByIds(chatId, [ids.b2]);
    await advance(ids.b2, [ids.u1, ids.b1, ids.u2, ids.b2]);
    expect(await cursor('episode-fold')).toBe(ids.u2);
    // Nothing of what was read is left: the cursor stays where it is.
    await advance(ids.b2, [ids.b2]);
    expect(await cursor('episode-fold')).toBe(ids.u2);
  });

  it('moves on from a line the chat no longer has', async () => {
    await repos().memoryExtractionCursors.setCursor(chatId, 'episode-fold', crypto.randomUUID());
    await advance(ids.u1);
    expect(await cursor('episode-fold')).toBe(ids.u1);
  });

  describe.each<Side>(['parent', 'child'])('a fold pass reports where the cursor stands (%s)', (where) => {
    /** The episode pass over the first two turns. */
    const foldTwoTurns = () => side.run(where, () => runWithJobScope('job-1', async () => {
      const ctx = await buildExtractionContext(chatId, 'user-1', { connectionProfileId: profileId, summaryReaders });
      return runFoldPass(ctx, 'episode-fold', { windowMessages: (await ctx.messages()).slice(0, 4) });
    }));

    it('at the end of what it read', async () => {
      expect(await foldTwoTurns()).toMatchObject({ slices: 1, cursorAdvancedTo: ids.b2 });
      expect(await cursor('episode-fold')).toBe(ids.b2);
    });

    it('further on, when another job had read past it', async () => {
      duringMemoryCall = () => inParent(() => repos().memoryExtractionCursors.setCursor(chatId, 'episode-fold', ids.u3));
      expect(await foldTwoTurns()).toMatchObject({ slices: 1, cursorAdvancedTo: ids.u3 });
      expect(await cursor('episode-fold')).toBe(ids.u3);
    });

    it('at the furthest line left, when the last one read was deleted', async () => {
      duringMemoryCall = () => inParent(() => repos().chats.deleteMessagesByIds(chatId, [ids.b2]));
      expect(await foldTwoTurns()).toMatchObject({ slices: 1, cursorAdvancedTo: ids.u2 });
      expect(await cursor('episode-fold')).toBe(ids.u2);
    });

    it('nowhere, when nothing it read is left', async () => {
      duringMemoryCall = () => inParent(() => repos().chats.deleteMessagesByIds(chatId, [ids.u1, ids.b1, ids.u2, ids.b2]));
      expect(await foldTwoTurns()).toMatchObject({ slices: 1, cursorAdvancedTo: null });
      expect(await cursor('episode-fold')).toBeNull();
    });
  });

  it('leaves a turn\'s cursor with its job\'s other writes (#956)', async () => {
    await droppedJob(() => liveCursorStore(chatId).advance('turn', ids.b1));
    expect(await inParent(() => repos().memoryExtractionCursors.findCursor(chatId, 'turn'))).toBeNull();
  });
});
