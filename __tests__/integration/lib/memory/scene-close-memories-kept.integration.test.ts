/**
 * What the operator confirmed at a scene close outlives the machinery that
 * rewrites extracted memories: regenerating a chat's memories, regenerating all
 * of them, and re-drawing the memories of an edited line. A real instance; the
 * jobs are queued and never run.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/auth/session');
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { handleMemoryRegenerateChat } from '@/lib/background-jobs/handlers/memory-regenerate-chat';
import { enqueueMemoryExtraction } from '@/lib/background-jobs/queue-service';
import { admitPrepared, updateMemory, type AdmissionRow } from '@/lib/memory/admission';
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse';
import { FOLD_MEMORY_KEYWORD } from '@/lib/memory/recall/tags';
import { applyNearDuplicateFolds } from '@/lib/memory/maintenance/fold-near-duplicates';
import { retireChatMemories } from '@/lib/memory/retire';
import { regenerateEditedMessageMemories, retireTurnMemoriesBeforeReread } from '@/lib/services/chat-message/message-edit-impact';
import { POST as memoriesPost } from '@/server/routes/v1/memories/route';
import { POST as messagePost } from '@/server/routes/v1/messages/[id]/route';

let instance: RealInstance;
let profileId: string;
let ada: string;
let bram: string;
const repos = () => getRepositories();
const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

beforeAll(async () => {
  instance = await startRealInstance('scene-close-memories');
  profileId = (await repos().connections.create({
    name: 'Desk', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as any)).id;
  ada = (await repos().characters.create({ name: 'Ada' } as any)).id;
  bram = (await repos().characters.create({ name: 'Bram' } as any)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

/** A four-line chat: u1 a1 (closed stretch) u2 a2, with the seat run by `profileId`. */
async function newChat() {
  const seat = { id: crypto.randomUUID(), type: 'CHARACTER', characterId: ada, controlledBy: 'llm', connectionProfileId: profileId,
    displayOrder: 0, isActive: true, createdAt: at(0), updatedAt: at(0) };
  const chat = await repos().chats.create({ title: 'The fair', participants: [seat], tags: [], contextSummary: null } as any);
  const ids = [0, 1, 2, 3].map(() => crypto.randomUUID());
  for (const [i, id] of ids.entries()) {
    await repos().chats.addMessage(chat.id, {
      type: 'message', id, role: i % 2 ? 'ASSISTANT' : 'USER', content: `Line ${i}`, createdAt: at(i + 1),
      ...(i % 2 ? { participantId: seat.id } : {}), attachments: [],
    } as any);
  }
  const [u1, a1, u2, a2] = ids;
  return { chatId: chat.id, u1, a1, u2, a2 };
}
const closeThrough = (chatId: string, messageId: string) => repos().chatSceneCloses.create({
  chatId, seq: 1, kind: 'filed', throughMessageId: messageId, throughAt: at(2), title: 'The fair', record: [],
} as any);
const memory = async (chatId: string, sourceMessageId: string, content: string, extra: Record<string, unknown> = {}) =>
  (await repos().memories.create({
    characterId: ada, aboutCharacterId: null, chatId, sourceMessageId, content, summary: content, keywords: [], tags: [],
    importance: 0.6, reinforcedImportance: 0.6, source: 'AUTO', embedding: new Float32Array([1, 0, 0]), ...extra,
  } as any)).id;
const episode = { kind: 'episodic', keywords: [AUTOMATIC_EPISODE_KEYWORD] };
const remaining = async (ids: Record<string, string>) => {
  const found = new Set((await repos().memories.findByIds(Object.values(ids))).map((m) => m.id));
  return Object.keys(ids).filter((key) => found.has(ids[key]));
};
const regenerate = (chatId: string) =>
  handleMemoryRegenerateChat({ id: crypto.randomUUID(), payload: { chatId, connectionProfileId: profileId } } as never);

describe('regenerating one chat', () => {
  it('keeps the close\'s memories and the episodes nothing would write again, and reads on from the close', async () => {
    const { chatId, a1, a2 } = await newChat();
    const close = await closeThrough(chatId, a1);
    const ids = {
      close: await memory(chatId, a1, 'Ada won the hoopla.', { kind: 'episodic', sceneCloseId: close.id }),
      bystanderEpisode: await memory(chatId, a1, 'There was a fair.', { ...episode, characterId: bram }),
      turnInClose: await memory(chatId, a1, 'Ada likes hoopla.'),
      laterEpisode: await memory(chatId, a2, 'They walked home.', episode),
    };
    await repos().memoryExtractionCursors.setCursor(chatId, 'other-fold', a2);

    await regenerate(chatId);

    expect(await remaining(ids)).toEqual(['close', 'bystanderEpisode']);
    expect(await repos().memoryExtractionCursors.findCursor(chatId, 'episode-fold')).toBe(a1);
    expect(await repos().memoryExtractionCursors.findCursor(chatId, 'other-fold')).toBeNull();
  });

  it('rebuilds the episodes from the start when the close has no memories', async () => {
    const { chatId, a1 } = await newChat();
    await closeThrough(chatId, a1);
    const ids = { episode: await memory(chatId, a1, 'There was a fair.', episode) };
    await regenerate(chatId);
    expect(await remaining(ids)).toEqual([]);
    expect(await repos().memoryExtractionCursors.findCursor(chatId, 'episode-fold')).toBeNull();
  });

  it('says how many scene-close memories a wipe spared', async () => {
    const { chatId, a1 } = await newChat();
    await memory(chatId, a1, 'Ada won the hoopla.', { sceneCloseId: crypto.randomUUID() });
    expect(await retireChatMemories(chatId)).toMatchObject({ retired: 0, spared: 1, sparedBy: { 'scene-close': 1 } });
  });
});

it('re-drawing the memories of an edited line replaces the turn\'s own and keeps what was only stamped there (#975)', async () => {
  const { chatId, a2 } = await newChat();
  const ids = {
    turn: await memory(chatId, a2, 'Ada likes lanterns.', { keywords: ['lanterns'] }),
    fold: await memory(chatId, a2, 'Bram is tired of fairs.', {
      aboutCharacterId: bram, keywords: ['fairs', FOLD_MEMORY_KEYWORD, 'present', 'scope: wide', 'information'],
    }),
    episode: await memory(chatId, a2, 'They walked home.', episode),
    close: await memory(chatId, a2, 'Ada won the hoopla.', { kind: 'episodic', sceneCloseId: crypto.randomUUID() }),
  };
  await repos().chats.updateMessage(chatId, a2, { content: 'Line 3, rewritten' } as any);
  const chat = (await repos().chats.findById(chatId))!;
  const messages = (await repos().chats.getMessages(chatId)).filter((m) => m.type === 'message') as any[];

  const result = await regenerateEditedMessageMemories(chat, messages, messages.find((m) => m.id === a2));

  expect(result.memoriesRetired).toBe(1);
  expect(result.jobId).toBeTruthy();
  expect(await remaining(ids)).toEqual(['fold', 'episode', 'close']);

  // A job of the turn that was running meanwhile wrote one more: the reread
  // retires it before it reads, and keeps the same rows (#1009).
  const job = (await repos().backgroundJobs.findById(result.jobId!))!;
  const late = await memory(chatId, a2, 'Ada likes lanterns.', { keywords: ['lanterns'] });
  expect(await retireTurnMemoriesBeforeReread(job.payload as any)).toBe(1);
  expect(await remaining({ ...ids, late })).toEqual(['fold', 'episode', 'close']);
  expect(await retireTurnMemoriesBeforeReread(job.payload as any)).toBe(0);
});

it('what a stretch added about a turn memory outlives an edit of the turn, and an edit of its own keywords (#1021, #1022)', async () => {
  const { chatId, a2 } = await newChat();
  // cos ≈ 0.87: close enough to reinforce, not a near-duplicate; far from every other row here.
  const embedding = new Float32Array([0, 0, 1]);
  const near = new Float32Array([0, Math.sqrt(1 - 0.87 ** 2), 0.87]);
  const turn = await memory(chatId, a2, 'Bram will repair the clock.', { aboutCharacterId: bram, embedding });
  const admitted = await admitPrepared({
    row: {
      characterId: ada, aboutCharacterId: bram, chatId, sourceMessageId: a2, source: 'AUTO', kind: 'semantic',
      content: 'Bram will repair the clock with a brass spring.', summary: 'Bram needs a brass spring.',
      keywords: ['clock', FOLD_MEMORY_KEYWORD],
    },
    embedding: near, userId: 'user-1', embeddingAttempts: 1, notes: [],
  });
  expect(admitted.action.kind).toBe('insert-linked');
  expect(admitted.linkedIds).toContain(turn);
  const fold = admitted.memory!.id;
  expect(await updateMemory(ada, fold, { keywords: ['spring'] }, { userId: 'user-1' })).toMatchObject({ ok: true });

  const editLine = async () => {
    const chat = (await repos().chats.findById(chatId))!;
    const messages = (await repos().chats.getMessages(chatId)).filter((m) => m.type === 'message') as any[];
    await regenerateEditedMessageMemories(chat, messages, messages.find((m) => m.id === a2));
  };
  await editLine();

  expect(await remaining({ turn, fold })).toEqual(['fold']);
  const [kept] = await repos().memories.findByIds([fold]);
  expect(kept).toMatchObject({ content: expect.stringContaining('brass spring'), keywords: ['spring', FOLD_MEMORY_KEYWORD] });

  // The turn read again: a row of its own beside the stretch's, so that a
  // second edit retires its wording too.
  const reread = await admitPrepared({
    row: {
      characterId: ada, aboutCharacterId: bram, chatId, sourceMessageId: a2, source: 'AUTO', kind: 'semantic',
      content: 'Bram will repair the clock by Friday.', summary: 'Bram will repair the clock by Friday.', keywords: ['clock'],
    },
    embedding, userId: 'user-1', embeddingAttempts: 1, notes: [],
  });
  expect(reread.action).toEqual({ kind: 'insert-linked', linkTo: [fold], reason: 'mismatch' });
  await editLine();
  expect(await remaining({ reread: reread.memory!.id, fold })).toEqual(['fold']);
  expect((await repos().memories.findByIds([fold]))[0].content).toBe(kept.content);
});

describe('what another line added about a memory outlives an edit of the memory\'s own line (#1022)', () => {
  const CLOCK = new Float32Array([0, 0, 1]);
  /** cos(CLOCK, SPRING) ≈ 0.87: close enough to reinforce, not a near-duplicate. */
  const SPRING = new Float32Array([0, Math.sqrt(1 - 0.87 ** 2), 0.87]);
  const PROMISE = 'Bram will repair the clock.';
  const DETAIL = 'Bram will repair the clock with a brass spring from Tamsin.';

  /** A fresh holder, whose book holds nothing but what the case puts there. */
  async function newBook() {
    const chat = await newChat();
    const holder = (await repos().characters.create({ name: 'Odalys' } as any)).id;
    const seed = (sourceMessageId: string, content: string, extra: Record<string, unknown> = {}) =>
      memory(chat.chatId, sourceMessageId, content, { characterId: holder, aboutCharacterId: bram, embedding: CLOCK, ...extra });
    const admit = (sourceMessageId: string, content: string, embedding: Float32Array, extra: Partial<AdmissionRow> = {}) =>
      admitPrepared({
        row: {
          characterId: holder, aboutCharacterId: bram, chatId: chat.chatId, sourceMessageId, source: 'AUTO', kind: 'semantic',
          content, summary: content, keywords: ['clock'], ...extra,
        },
        embedding, userId: 'user-1', embeddingAttempts: 1, notes: [],
      });
    const editLine = async (messageId: string) => {
      const row = (await repos().chats.findById(chat.chatId))!;
      const messages = (await repos().chats.getMessages(chat.chatId)).filter((m) => m.type === 'message') as any[];
      return regenerateEditedMessageMemories(row, messages, messages.find((m) => m.id === messageId));
    };
    return { ...chat, holder, seed, admit, editLine };
  }
  const read = async (id: string) => (await repos().memories.findByIds([id]))[0];

  it('a later turn\'s detail has its own row, through two edits of the first line', async () => {
    const { a1, a2, seed, admit, editLine } = await newBook();
    const first = await seed(a1, PROMISE);
    const later = await admit(a2, DETAIL, SPRING);
    expect(later.action).toEqual({ kind: 'insert-linked', linkTo: [first], reason: 'mismatch' });
    expect(await read(first)).toMatchObject({ content: PROMISE, reinforcementCount: 1 });
    const detail = later.memory!.id;
    const before = await read(detail);
    expect(before.relatedMemoryIds).toEqual([first]);

    const edited = await editLine(a1);
    expect(edited.memoriesRetired).toBe(1);
    expect(await remaining({ first, detail })).toEqual(['detail']);
    const kept = await read(detail);
    expect(kept).toMatchObject({ content: DETAIL, sourceMessageId: a2, reinforcementCount: 1, relatedMemoryIds: [] });
    expect(kept.embedding).toEqual(before.embedding);
    const job = (await repos().backgroundJobs.findById(edited.jobId!))!;
    expect(await retireTurnMemoriesBeforeReread(job.payload as any)).toBe(0);

    // The reread names someone new: a row of its own again, which the next edit retires.
    const reread = await admit(a1, 'Bram will repair the clock for Marguerite.', CLOCK);
    expect(reread.action).toEqual({ kind: 'insert-linked', linkTo: [detail], reason: 'mismatch' });
    expect(reread.memory!.sourceMessageId).toBe(a1);
    await editLine(a1);
    expect(await remaining({ reread: reread.memory!.id, detail })).toEqual(['detail']);
    expect((await read(detail)).content).toBe(DETAIL);
  });

  it('editing the later line retires its detail and leaves the first memory as written', async () => {
    const { a1, a2, seed, admit, editLine } = await newBook();
    const first = await seed(a1, PROMISE);
    const detail = (await admit(a2, DETAIL, SPRING)).memory!.id;
    await editLine(a2);
    expect(await remaining({ first, detail })).toEqual(['first']);
    expect(await read(first)).toMatchObject({ content: PROMISE, reinforcementCount: 1 });
  });

  it('a detail added about an established fact survives an edit of the fact', async () => {
    const { chatId, a2, seed, admit, editLine } = await newBook();
    const factLine = crypto.randomUUID();
    await repos().chats.addMessage(chatId, {
      type: 'message', id: factLine, role: 'ASSISTANT', content: PROMISE, createdAt: at(6),
      systemSender: 'host', systemKind: 'established-fact', attachments: [],
    } as any);
    const fact = await seed(factLine, PROMISE, { source: 'MANUAL' });
    const later = await admit(a2, DETAIL, SPRING);
    expect(later.action).toEqual({ kind: 'insert-linked', linkTo: [fact], reason: 'mismatch' });
    await editLine(factLine);
    expect(await remaining({ fact, detail: later.memory!.id })).toEqual(['detail']);
  });

  it('a closed scene\'s memory is never folded into a turn\'s event', async () => {
    const { a1, seed, admit, editLine } = await newBook();
    const event = await seed(a1, PROMISE, { kind: 'episodic' });
    const sceneCloseId = crypto.randomUUID();
    const close = await admit(a1, PROMISE, SPRING, { kind: 'episodic', sceneCloseId });
    expect(close.action).toEqual({ kind: 'insert-linked', linkTo: [event], reason: 'mismatch' });
    expect((await read(close.memory!.id)).sceneCloseId).toBe(sceneCloseId);
    await editLine(a1);
    expect(await remaining({ event, close: close.memory!.id })).toEqual(['close']);
  });

  it('survives re-attributing the first line', async () => {
    const { chatId, a1, a2, seed, admit } = await newBook();
    const first = await seed(a1, PROMISE);
    const detail = (await admit(a2, DETAIL, SPRING)).memory!.id;
    const [seat] = (await repos().chats.findById(chatId))!.participants;
    const other = { ...seat, id: crypto.randomUUID(), characterId: bram, displayOrder: 1 };
    await repos().chats.update(chatId, { participants: [seat, other] } as any);

    const res = await (messagePost as any)(
      new Request(`http://localhost/api/v1/messages/${a1}?action=reattribute`, {
        method: 'POST', body: JSON.stringify({ newParticipantId: other.id }),
      }),
      { params: Promise.resolve({ id: a1 }) },
    );
    expect(res.status).toBe(200);
    expect(await remaining({ first, detail })).toEqual(['detail']);
    expect((await read(detail)).content).toBe(DETAIL);
  });

  it('maintenance folds two lines\' near-duplicates only when neither detail would move', async () => {
    const near = new Float32Array([0, Math.sqrt(1 - 0.95 ** 2), 0.95]);
    const fold = async (content: string) => {
      const { a1, a2, holder, seed } = await newBook();
      const ids = { first: await seed(a1, PROMISE), second: await seed(a2, content, { embedding: near }) };
      // The group as planned, before either row was edited by hand.
      const groups = [{ survivorId: ids.first, absorbedIds: [ids.second], minCosine: 0.95 }];
      const applied = await applyNearDuplicateFolds({ characterId: holder, groups, userId: 'user-1' });
      return { left: await remaining(ids), retired: applied.retiredIds.length, first: await read(ids.first) };
    };
    expect(await fold(DETAIL)).toMatchObject({
      left: ['first', 'second'], retired: 0, first: { content: PROMISE, reinforcementCount: 1 },
    });
    expect(await fold(PROMISE)).toMatchObject({ left: ['first'], retired: 1, first: { content: PROMISE, reinforcementCount: 2 } });
  });
});

it('regenerating everything clears the extraction queue but leaves a queued scene close', async () => {
  const { chatId, u1 } = await newChat();
  const sceneCloseId = crypto.randomUUID();
  const base = { chatId, connectionProfileId: profileId, extractionAnchorMessageId: null };
  const turnJob = await enqueueMemoryExtraction({ ...base, turnOpenerMessageId: u1 });
  const foldJob = await enqueueMemoryExtraction({ ...base, turnOpenerMessageId: null, pass: 'episode-fold' });
  const closeJob = await enqueueMemoryExtraction({ ...base, turnOpenerMessageId: null, pass: 'scene-close', sceneCloseId });

  const res = await (memoriesPost as any)(
    new Request('http://localhost/api/v1/memories?action=regenerate-all', { method: 'POST', body: '{}' }),
  );
  expect(res.status).toBe(200);
  expect(await repos().backgroundJobs.findById(turnJob)).toBeNull();
  expect(await repos().backgroundJobs.findById(foldJob)).toBeNull();
  expect((await repos().backgroundJobs.findById(closeJob))?.status).toBe('PENDING');
});
