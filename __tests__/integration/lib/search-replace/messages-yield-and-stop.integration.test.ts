/**
 * Search & Replace over messages and chat rows lets the server answer others
 * between chats, so a Stop asked for while it runs is seen. Every read and
 * write of the pass is a synchronous SQLite call: only a real database shows
 * that a loop of awaited calls never gives the event loop a turn.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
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

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn(), wakeProcessor: jest.fn() }));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { chatRowsHandler } from '@/lib/search-replace/global/chat-rows';
import { messagesHandler } from '@/lib/search-replace/global/messages';
import { executeSearchReplace, getSearchReplacePreview } from '@/lib/search-replace/search-replace-service';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';

const CHATS = 12;
const PER_CHAT = 5;
let instance: RealInstance;
let characterId: string;

/** Counts the event loop's turns while `work` runs, and reports the count as it goes. */
async function countingTurns<T>(work: (turns: () => number) => Promise<T>): Promise<{ result: T; turns: number }> {
  let turns = 0;
  let going = true;
  const tick = () => { if (going) { turns++; setImmediate(tick); } };
  setImmediate(tick);
  try {
    const result = await work(() => turns);
    return { result, turns };
  } finally {
    going = false;
  }
}

beforeAll(async () => {
  instance = await startRealInstance('replace-yields');
  const repos = getRepositories();
  characterId = (await repos.characters.create({ name: 'Marlow' } as any)).id;
  const now = new Date().toISOString();
  for (let c = 0; c < CHATS; c++) {
    const chat = await repos.chats.create({
      title: `Marlow ${c}`, contextSummary: null, tags: [],
      participants: [{ id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'user', displayOrder: 0, isActive: true, createdAt: now, updatedAt: now }],
    } as any);
    for (let m = 0; m < PER_CHAT; m++) {
      await repos.chats.addMessage(chat.id, {
        type: 'message', id: crypto.randomUUID(), role: 'ASSISTANT', content: 'Marlow walked along the wall.', createdAt: now, attachments: [],
      } as any);
    }
  }
}, 240_000);
afterAll(async () => { await instance?.stop(); });

const run = (stopRequested: () => boolean = () => false, from = 'Marlow', to = 'Jasper') =>
  ({ matcher: createTextMatcher(from, to), userId: 'user-1', stopRequested }) as any;

it('a preview gives the server a turn for every chat', async () => {
  const messages = await countingTurns(() => messagesHandler.scan(run(), new Set(['messages'] as const)));
  expect(messages.result[0].records).toBe(CHATS * PER_CHAT);
  expect(messages.turns).toBeGreaterThanOrEqual(CHATS - 1);
  const rows = await countingTurns(() => chatRowsHandler.scan(run(), new Set(['chat-titles'] as const)));
  expect(rows.turns).toBeGreaterThanOrEqual(CHATS - 1);
});

it('a stop that arrives while messages are rewritten ends the pass before the next chat', async () => {
  const { result } = await countingTurns((turns) =>
    messagesHandler.apply(run(() => turns() >= 3), new Set(['messages'] as const), () => {}));
  expect(result[0].recordsChanged).toBeGreaterThan(0);
  expect(result[0].recordsChanged).toBeLessThan(CHATS * PER_CHAT);
  // Whole chats only.
  expect(result[0].recordsChanged % PER_CHAT).toBe(0);
});

it('a stop that arrives while titles are rewritten ends the pass before the next chat', async () => {
  const { result } = await countingTurns((turns) =>
    chatRowsHandler.apply(run(() => turns() >= 3), new Set(['chat-titles'] as const), () => {}));
  expect(result[0].recordsChanged).toBeGreaterThan(0);
  expect(result[0].recordsChanged).toBeLessThan(CHATS);
});

it('a chat renamed while the pass runs keeps its new name', async () => {
  const repos = getRepositories();
  const [chat] = (await repos.chats.findAll()).filter((c) => c.title.startsWith('Marlow')).slice(-1);
  let renamed = false;
  await chatRowsHandler.apply(run(() => {
    // Asked before each chat, so this is another request landing mid-pass.
    if (!renamed) { renamed = true; void repos.chats.update(chat.id, { title: 'Harbour nights' }); }
    return false;
  }), new Set(['chat-titles'] as const), () => {});
  expect((await repos.chats.findById(chat.id))?.title).toBe('Harbour nights');
});

it('the replace within one character gives the server a turn for every chat', async () => {
  const request = {
    scope: { type: 'character' as const, characterId }, searchText: 'walked', replaceText: 'strolled',
    includeMessages: true, includeMemories: false,
  };
  const preview = await countingTurns(() => getSearchReplacePreview(request));
  expect(preview.result.messageMatches).toBe(CHATS * PER_CHAT);
  expect(preview.turns).toBeGreaterThanOrEqual(CHATS - 1);
  const executed = await countingTurns(() => executeSearchReplace(request, 'user-1'));
  expect(executed.result.messagesUpdated).toBe(CHATS * PER_CHAT);
  expect(executed.turns).toBeGreaterThanOrEqual(CHATS - 1);
});

describe('one very large chat (#976)', () => {
  const MANY = 320;
  // Long enough that the text is stored compressed, as a real line is.
  const line = (n: number) => `Line ${n}: the lantern swung over the quay. ${'The tide turned and the gulls went quiet. '.repeat(12)}`;
  let chatId: string;
  let ids: string[];

  beforeAll(async () => {
    const repos = getRepositories();
    const start = Date.now();
    const now = new Date(start).toISOString();
    chatId = (await repos.chats.create({
      title: 'Quayside', contextSummary: null, tags: [],
      participants: [{ id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'user', displayOrder: 0, isActive: true, createdAt: now, updatedAt: now }],
    } as any)).id;
    ids = Array.from({ length: MANY }, () => crypto.randomUUID());
    for (const [n, id] of ids.entries()) {
      await repos.chats.addMessage(chatId, {
        type: 'message', id, role: 'ASSISTANT', content: line(n), createdAt: new Date(start + n).toISOString(), attachments: [],
      } as any);
    }
  }, 120_000);

  it('gives the server turns while a preview reads it', async () => {
    const { result, turns } = await countingTurns(() =>
      messagesHandler.scan(run(() => false, 'lantern', 'lamp'), new Set(['messages'] as const)));
    expect(result[0].records).toBe(MANY);
    expect(turns).toBeGreaterThanOrEqual(5);
  });

  it('gives the server turns while its matches are counted', async () => {
    const { result, turns } = await countingTurns(() => getRepositories().chats.countMessagesWithText(chatId, 'lantern'));
    expect(result).toBe(MANY);
    expect(turns).toBeGreaterThanOrEqual(5);
  });

  it('gives the server turns while it is rewritten, and keeps edits made at one', async () => {
    const repos = getRepositories();
    const text = async (id: string) =>
      ((await repos.chats.getMessages(chatId)).find((m) => m.id === id) as { content: string } | undefined)?.content;
    const [reworded, cleared, deleted] = ids.slice(-3);

    let interrupted = false;
    let finished = false;
    const interrupt = async () => {
      if (finished || interrupted) return;
      // Wait for a turn that falls among the writes: some done, these not yet.
      if (!(await text(ids[0]))?.includes('lamp ')) { setImmediate(() => void interrupt()); return; }
      expect(await text(reworded)).toContain('lantern');
      await repos.chats.updateMessage(chatId, reworded, { content: 'Someone dropped the lantern.' } as any);
      await repos.chats.updateMessage(chatId, cleared, { content: 'All was dark.' } as any);
      await repos.chats.deleteMessagesByIds(chatId, [deleted]);
      interrupted = true;
    };
    setImmediate(() => void interrupt());

    const counts = await repos.chats.replaceInMessages(chatId, 'lantern', 'lamp');
    finished = true;

    expect(interrupted).toBe(true);
    expect(await text(reworded)).toBe('Someone dropped the lamp.');
    expect(await text(cleared)).toBe('All was dark.');
    expect(await text(deleted)).toBeUndefined();
    expect(await text(ids[1])).toBe(line(1).replace('lantern', 'lamp'));
    expect(counts.spoken).toEqual({ messages: MANY - 2, occurrences: MANY - 2 });
  });
});
