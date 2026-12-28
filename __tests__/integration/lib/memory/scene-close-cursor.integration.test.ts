/**
 * A scene close moves the chat's `episode-fold` cursor only forward (#1123).
 * The move used to be checked in the job child and applied later in the
 * parent, so a fold or catch-up that read further in between was taken back,
 * and what it had read was read, and remembered, again.
 *
 * A real instance. The job child is its real repository proxy, with the
 * host-RPC joined to the real dispatcher; its buffered writes are held, then
 * applied by the real dispatcher.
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

// Which process a piece of work runs in follows the work, not the environment.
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import * as runtime from '@/lib/process/runtime';
import { getRepositories } from '@/lib/repositories/factory';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { flushPendingWrites, runWithJobScope } from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction';
import { advanceFoldCursorOnHost } from '@/lib/memory/extraction/cursors';
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/origin-keywords';
import { removeLatestClose } from '@/lib/scene-close/service';

const side = (runtime as unknown as { side: { run<T>(where: 'parent' | 'child', work: () => T): T } }).side;

let instance: RealInstance;
let profileId: string;
let odile: string;
const repos = () => getRepositories();
const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

/** Counted over the whole file, so no two texts embed alike. */
let texts = 0;
/** What happens in the parent while the close's memory is being embedded. */
let duringAdmission: () => Promise<unknown>;

beforeAll(async () => {
  instance = await startRealInstance('scene-close-cursor');
  profileId = (await repos().connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as any)).id;
  odile = (await repos().characters.create({ name: 'Odile' } as any)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

let chatId: string;
/** The chat's eight lines, `m1` to `m8`; the close under test ends at `m4`. */
let ids: Record<string, string>;
let closeId: string;
let episodeId: string;

beforeEach(async () => {
  duringAdmission = async () => undefined;
  jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
    await side.run('parent', duringAdmission);
    const embedding = new Float32Array(256);
    embedding[texts++] = 1;
    return { embedding, model: 'm', dimensions: 256, provider: 'TEST' } as never;
  });

  const seat = {
    id: crypto.randomUUID(), type: 'CHARACTER', characterId: odile, controlledBy: 'llm', connectionProfileId: profileId,
    displayOrder: 0, isActive: true, hasHistoryAccess: true, createdAt: at(0), updatedAt: at(0),
  };
  chatId = (await repos().chats.create({ title: 'The lighthouse', participants: [seat], tags: [], contextSummary: null } as any)).id;
  ids = {};
  for (let i = 1; i <= 8; i++) {
    ids[`m${i}`] = crypto.randomUUID();
    await repos().chats.addMessage(chatId, {
      type: 'message', id: ids[`m${i}`], role: i % 2 ? 'USER' : 'ASSISTANT', content: `Line ${i}`, createdAt: at(i),
      ...(i % 2 ? {} : { participantId: seat.id }), attachments: [],
    } as any);
  }
  closeId = await closeThrough(1, 'm4');
  const embedding = new Float32Array(256);
  embedding[texts++] = 1;
  episodeId = (await repos().memories.create({
    characterId: odile, aboutCharacterId: null, chatId, sourceMessageId: ids.m3, content: 'The lamp went out.', summary: 'The lamp went out.',
    kind: 'episodic', keywords: [AUTOMATIC_EPISODE_KEYWORD], tags: [], importance: 0.6, reinforcedImportance: 0.6, source: 'AUTO', embedding,
  } as any)).id;
});

async function closeThrough(seq: number, last: string): Promise<string> {
  return (await repos().chatSceneCloses.create({
    chatId, seq, kind: 'filed', throughMessageId: ids[last], throughAt: at(Number(last.slice(1))), title: 'The lighthouse',
    record: [{
      text: 'Odile relit the lamp by hand.', lead: 'The lamp relit',
      firstMessageId: ids.m1, lastMessageId: ids[last], witnessCharacterIds: [odile],
    }],
  } as any)).id;
}

/** The line the episode cursor stands on, by name. */
async function cursor(): Promise<string | null> {
  const id = await repos().memoryExtractionCursors.findCursor(chatId, 'episode-fold');
  return id && (Object.keys(ids).find((name) => ids[name] === id) ?? id);
}
const setCursor = (name: string) => repos().memoryExtractionCursors.setCursor(chatId, 'episode-fold', ids[name]);
/** Another job's fold, whose slice ended at `name`. */
const foldReadsThrough = (name: string) =>
  advanceFoldCursorOnHost({ chatId, pass: 'episode-fold', messageId: ids[name], readMessageIds: [ids[name]] });

/** One attempt of the close's job in the job child; answers its buffered writes, not yet applied. */
const attempt = () => side.run('child', () => runWithJobScope('job-1', async () => {
  await handleMemoryExtraction({
    id: 'job-1', type: 'MEMORY_EXTRACTION', attempts: 1,
    payload: { chatId, connectionProfileId: profileId, turnOpenerMessageId: null, pass: 'scene-close', sceneCloseId: closeId },
  } as never);
  return flushPendingWrites();
}));
/** The parent applies them, as they cross the IPC channel. */
const apply = (writes: Awaited<ReturnType<typeof attempt>>) =>
  applyWritesUnsafe('job-1', structuredClone(writes), 'MEMORY_EXTRACTION', chatId);
const closeMemories = async () => (await repos().memories.findByChatId(chatId)).filter((m) => m.sceneCloseId === closeId);
const episodeStands = async () => (await repos().memories.findByIds([episodeId])).length === 1;

describe('a close\'s job moves the episode cursor', () => {
  it.each([['from before the close', 'm2'], ['when the chat has none', null]])(
    'to the close\'s last message (%s)', async (_case, start) => {
      if (start) await setCursor(start);
      await apply(await attempt());
      expect(await cursor()).toBe('m4');
      expect(await closeMemories()).toHaveLength(1);
      expect(await episodeStands()).toBe(false);
    });

  it('never back from where another job read to before its writes were applied', async () => {
    await setCursor('m2');
    const held = await attempt();
    await foldReadsThrough('m7');
    await apply(held);
    expect(await cursor()).toBe('m7');
    expect(await episodeStands()).toBe(false);
  });

  it('never back from where another job read to while it was admitting', async () => {
    await setCursor('m2');
    duringAdmission = () => foldReadsThrough('m7');
    await apply(await attempt());
    expect(await closeMemories()).toHaveLength(1);
    expect(await cursor()).toBe('m7');
  });

  it('not at all when it admitted no memory', async () => {
    await setCursor('m2');
    duringAdmission = async () => { throw new Error('the embedding provider is down'); };
    await apply(await attempt());
    expect(await closeMemories()).toEqual([]);
    expect(await cursor()).toBe('m2');
    expect(await episodeStands()).toBe(true);
  });

  it('at once, so a retry after a failed attempt retires the episodes and moves nothing back', async () => {
    await setCursor('m2');
    // The attempt fails after the pass: the parent drops its buffered writes.
    await attempt();
    expect(await cursor()).toBe('m4');
    expect(await episodeStands()).toBe(true);

    await foldReadsThrough('m7');
    await apply(await attempt());
    expect(await episodeStands()).toBe(false);
    expect(await cursor()).toBe('m7');
  });
});

describe('removing the latest close', () => {
  it.each([['at', 'm6'], ['before', 'm5']])(
    'still moves the cursor back when it is %s the close\'s last message', async (_case, stands) => {
      const second = await closeThrough(2, 'm6');
      await setCursor(stands);
      await removeLatestClose(chatId, second);
      expect(await cursor()).toBe('m4');
    });

  it('clears it when there is no close before', async () => {
    await apply(await attempt());
    await removeLatestClose(chatId, closeId);
    expect(await cursor()).toBeNull();
    expect(await closeMemories()).toEqual([]);
  });
});
