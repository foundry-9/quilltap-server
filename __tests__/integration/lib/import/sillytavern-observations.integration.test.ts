/**
 * Reading a whole imported chat for memories also reads it for what the
 * characters learned about each other, and its folded part for episodes
 * (refactor 5.1, S14.P29). The daily sweep that would otherwise do so passes
 * over a chat quiet for more than 30 days. The import wizard always asks for a
 * title too, whose summary fold reads the same lines; they take turns. A real
 * instance; only the two fold passes are ever run, and by hand.
 */

jest.mock('@/lib/background-jobs/processor', () => ({
  ensureProcessorRunning: jest.fn(),
  isProcessorRunning: jest.fn(() => true),
  wakeProcessor: jest.fn(),
}));
jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks/core-execution'),
  executeCheapLLMTask: jest.fn(),
}));
jest.mock('@/lib/services/commonplace-notifications/relevant-conversations-refresh', () => ({
  refreshRelevantConversationsOnFold: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { LANE_PRIORITY } from '@/lib/background-jobs/job-lanes';
import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction';
import { wakeProcessor } from '@/lib/background-jobs/processor';
import { enqueueMemoryExtraction } from '@/lib/background-jobs/queue-service';
import { isContextSummaryFoldInFlight, whenContextSummaryFoldsSettled } from '@/lib/chat/context-summary';
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { setMemoryExtractionModeSettings } from '@/lib/instance-settings';
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import { QUEUED_OR_RUNNING } from '@/lib/schemas/job-status-sets';
import { importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import { handleQueueMemories } from '@/server/routes/v1/chats/[id]/actions/memories';

const YEAR_AGO = Date.now() - 365 * 86_400_000;

let instance: RealInstance | undefined;
let profileId: string;
let tobiah: string;
let hesper: string;
const repos = () => getRepositories();

beforeAll(async () => {
  instance = await startRealInstance('sillytavern-observations');
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  tobiah = (await repos().characters.create({ name: 'Tobiah' } as never)).id;
  hesper = (await repos().characters.create({ name: 'Hesper' } as never)).id;
}, 240_000);
afterEach(async () => {
  jest.restoreAllMocks();
  await setMemoryExtractionModeSettings(() => ({ otherPass: 'hybrid' }) as never);
});
afterAll(async () => { await instance?.stop(); });

const SAID = ['Is it lit?', 'Since four.', 'And the tide?', 'Turning.'];

/** Two turns, or as many as the lines make; the last line about a year old. */
async function importOldChat(createMemories: boolean, triggerTitleGeneration = false, said: readonly string[] = SAID) {
  const line = (name: string, mes: string, minute: number) =>
    ({ name, is_user: name === 'Tobiah', is_name: true, send_date: YEAR_AGO + minute * 60_000, mes });
  return importMultiCharacterChat(SINGLE_USER_ID, {
    chatData: { messages: said.map((mes, i) => line(i % 2 ? 'Hesper' : 'Tobiah', mes, i)) } as never,
    mappings: [
      { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: tobiah, controlledBy: 'user' },
      { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: hesper, controlledBy: 'llm' },
    ] as never,
    defaultConnectionProfileId: profileId,
    createMemories,
    triggerTitleGeneration,
  }, repos());
}
async function jobsOf(chatId: string) {
  const rows = await repos().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', QUEUED_OR_RUNNING, { payloadField: 'chatId', payloadValue: chatId });
  const of = (pass: string) => rows.filter((job) => (job.payload.pass ?? 'turn') === pass);
  return { turns: of('turn'), others: of('other-fold'), episodes: of('episode-fold') };
}
const queueMemories = async (chatId: string) => handleQueueMemories(
  new Request(`http://localhost/api/v1/chats/${chatId}?action=queue-memories`, { method: 'POST' }),
  chatId, (await repos().chats.findById(chatId))!, { user: { id: SINGLE_USER_ID }, repos: repos() } as never,
);
const lastLine = async (chatId: string) => (await repos().chats.getMessages(chatId)).at(-1)!.id;

/** Both ways a person asks for it; each answers the count the person is shown. */
const WAYS: Array<[string, () => Promise<{ chatId: string; count: number | undefined }>]> = [
  ['the import', async () => {
    const { chat, memoryJobCount } = await importOldChat(true);
    return { chatId: chat.id, count: memoryJobCount };
  }],
  ['queue-memories', async () => {
    const { chat } = await importOldChat(false);
    const response = await queueMemories(chat.id);
    expect(response.status).toBe(200);
    return { chatId: chat.id, count: (await response.json() as { jobCount: number }).jobCount };
  }],
];

describe.each(WAYS)('a chat a year old, read by %s', (_way, analyze) => {
  it.each([['what the characters learned about each other', 'other-fold'], ['its episodes', 'episode-fold']])('L374: is read once for %s, beside its turns', async (_what, pass) => {
    const { chatId, count } = await analyze();
    const { turns, others, episodes } = await jobsOf(chatId);
    expect(turns).toHaveLength(2);
    expect(count).toBe(2);
    const queued = pass === 'other-fold' ? others : episodes;
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      priority: LANE_PRIORITY.backfill,
      payload: {
        chatId, pass, turnOpenerMessageId: null, extractionAnchorMessageId: await lastLine(chatId),
        connectionProfileId: profileId, ignoreIdle: true, backfill: true,
      },
    });
  });

  it('is read for its episodes only, when each turn already reads for the other', async () => {
    await setMemoryExtractionModeSettings(() => ({ otherPass: 'turn' }) as never);
    const { chatId } = await analyze();
    const { turns, others, episodes } = await jobsOf(chatId);
    expect(turns).toHaveLength(2);
    expect(others).toEqual([]);
    expect(episodes).toHaveLength(1);
  });

  it('keeps its turns when those two jobs cannot be queued', async () => {
    jest.spyOn(repos().backgroundJobs, 'create').mockRejectedValue(new Error('database is locked'));
    const { chatId, count } = await analyze();
    expect(count).toBe(2);
    expect((await jobsOf(chatId)).turns).toHaveLength(2);
  });
});

it('is still read for its episodes when the job for the other cannot be queued', async () => {
  const { chat } = await importOldChat(false);
  const { backgroundJobs } = repos();
  const create = backgroundJobs.create.bind(backgroundJobs);
  jest.spyOn(backgroundJobs, 'create').mockImplementation(async (...args) => {
    if ((args[0].payload as { pass?: string }).pass === 'other-fold') throw new Error('database is locked');
    return create(...args);
  });
  await queueMemories(chat.id);
  const { others, episodes } = await jobsOf(chat.id);
  expect(others).toEqual([]);
  expect(episodes).toHaveLength(1);
});

it('does not take the job that rewrites the episodes of a reopened scene for one that reads the chat', async () => {
  const { chat } = await importOldChat(false);
  const messages = await repos().chats.getMessages(chat.id);
  const ranged = await enqueueMemoryExtraction({
    chatId: chat.id, connectionProfileId: profileId, turnOpenerMessageId: null, extractionAnchorMessageId: null, pass: 'episode-fold',
    episodeRange: { sceneCloseId: '0d6a7c1e-4a55-4b7e-8a53-6b9f0c2d7e10', afterMessageId: null, throughMessageId: messages[1].id, skipCharacterIds: [] },
  });
  await queueMemories(chat.id);
  const { episodes } = await jobsOf(chat.id);
  expect(episodes).toHaveLength(2);
  expect(episodes.find((job) => job.id !== ranged)!.payload.episodeRange).toBeUndefined();
});

it.each(['PENDING', 'FAILED'] as const)('starts no second chain beside a %s one of the chat, and does not take another pass or another chat for one', async (status) => {
  const { chat } = await importOldChat(false);
  const { chat: other } = await importOldChat(false);
  const base = { connectionProfileId: profileId, turnOpenerMessageId: null, extractionAnchorMessageId: null };
  // A continuation: its key is its cursor, so the enqueue dedupe alone would not see it.
  const cursor = (await repos().chats.getMessages(chat.id))[0].id;
  const chain = await enqueueMemoryExtraction({ ...base, chatId: chat.id, pass: 'other-fold', cursor });
  await repos().backgroundJobs.update(chain, { status });
  await enqueueMemoryExtraction({ ...base, chatId: other.id, pass: 'episode-fold' });

  await queueMemories(chat.id);
  await queueMemories(other.id);

  const first = await jobsOf(chat.id);
  expect(first.others.map((job) => job.payload.cursor)).toEqual([cursor]);
  expect(first.episodes).toHaveLength(1);
  const second = await jobsOf(other.id);
  expect(second.others).toHaveLength(1);
  expect(second.episodes).toHaveLength(1);
});

it.each([['PENDING', true], ['PROCESSING', false]] as const)('a %s one takes the connection profile and the flags of a later request: %s', async (status, takes) => {
  const { chat } = await importOldChat(false);
  const cursor = (await repos().chats.getMessages(chat.id))[0].id;
  const payload = {
    chatId: chat.id, pass: 'other-fold' as const, turnOpenerMessageId: null, extractionAnchorMessageId: null,
    connectionProfileId: '5b0f6c52-3f0e-4c55-9d5e-2f6f7f0c1a11', cursor, backfill: true,
  };
  const chain = await enqueueMemoryExtraction(payload);
  await repos().backgroundJobs.update(chain, { status });

  await queueMemories(chat.id);

  const { others } = await jobsOf(chat.id);
  expect(others.map((job) => job.id)).toEqual([chain]);
  expect(others[0].payload).toEqual(takes ? { ...payload, connectionProfileId: profileId, ignoreIdle: true } : payload);
});

it.each(['the same', 'another'])('the daily sweep\'s waiting catch-ups, with %s profile, read on as the person asked: in a chat in use, and outside the hourly limit', async (which) => {
  const { chat } = await importOldChat(false);
  const { chat: untouched } = await importOldChat(false);
  // As `enqueueFoldCatchups` queues them, without either flag.
  const sweeps = async (chatId: string, pass: 'other-fold' | 'episode-fold') => {
    const payload = {
      chatId, pass, turnOpenerMessageId: null, extractionAnchorMessageId: (await repos().chats.getMessages(chatId))[1].id,
      connectionProfileId: which === 'the same' ? profileId : '5b0f6c52-3f0e-4c55-9d5e-2f6f7f0c1a11',
    };
    return { id: await enqueueMemoryExtraction(payload), payload };
  };
  const other = await sweeps(chat.id, 'other-fold');
  const episode = await sweeps(chat.id, 'episode-fold');
  const elsewhere = await sweeps(untouched.id, 'other-fold');

  await queueMemories(chat.id);

  const { others, episodes } = await jobsOf(chat.id);
  const asked = { connectionProfileId: profileId, ignoreIdle: true, backfill: true };
  expect(others.map(({ id, payload }) => ({ id, payload }))).toEqual([{ id: other.id, payload: { ...other.payload, ...asked } }]);
  expect(episodes.map(({ id, payload }) => ({ id, payload }))).toEqual([{ id: episode.id, payload: { ...episode.payload, ...asked } }]);
  expect((await jobsOf(untouched.id)).others[0].payload).toEqual(elsewhere.payload);
});

it('is queued when the running jobs cannot be listed', async () => {
  const { chat } = await importOldChat(false);
  const list = jest.spyOn(repos().backgroundJobs, 'findAbsorbers');
  const db = getRawDatabase()!;
  const prepare = db.prepare.bind(db);
  let failed = false;
  // The first listing finds the database locked; the ones after it are answered.
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (!failed && /^\s*SELECT\b[\s\S]*\bFROM\s+"?background_jobs\b/i.test(sql)) {
      failed = true;
      throw sqliteError('SQLITE_BUSY');
    }
    return prepare(sql);
  }) as never);
  await queueMemories(chat.id);
  await expect(list.mock.results[0].value).rejects.toThrow('database is locked');
  const { others, episodes } = await jobsOf(chat.id);
  expect(others).toHaveLength(1);
  expect(episodes).toHaveLength(1);
});

describe('while the summary fold that titles the import is still reading', () => {
  /** The lines each observation call was shown, in the order asked. */
  let read: string[][];
  /** The same for the episode calls. */
  let episodesRead: string[][];
  /** The lines of the chat under test. */
  let said: readonly string[];
  let summaryFails: boolean;
  let summaryHeld: boolean;
  let episodesFail: boolean;
  let letGo: () => void;

  beforeEach(async () => {
    // Only this test's jobs are there to be claimed.
    for (const { id } of await repos().backgroundJobs.findAbsorbers('MEMORY_EXTRACTION', QUEUED_OR_RUNNING)) await repos().backgroundJobs.delete(id);
    jest.mocked(wakeProcessor).mockClear();
    read = [];
    episodesRead = [];
    said = SAID;
    summaryFails = false;
    summaryHeld = false;
    episodesFail = false;
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    let texts = 0;
    jest.mocked(generateEmbeddingForUser).mockImplementation(async () => {
      const embedding = new Float32Array(256);
      embedding[texts++] = 1;
      return { embedding, model: 'm', dimensions: 256, provider: 'TEST' } as never;
    });
    jest.mocked(executeCheapLLMTask).mockImplementation(async (_sel, messages, _user, parse, task) => {
      const answer = (raw: string) => ({ success: true, result: (parse as (raw: string) => unknown)(raw) }) as never;
      if (task === 'fold-chat-summary') {
        if (summaryHeld) await held;
        if (!summaryFails) return answer('They spoke of the lamp.');
        await held;
        return { success: false, error: 'no answer' } as never;
      }
      const text = messages.map((m) => m.content).join('\n');
      const lines = said.filter((line) => text.includes(line));
      if (task === 'fold-episode-extraction') {
        if (episodesFail) return { success: false, timedOut: true, error: 'no answer in time' } as never;
        episodesRead.push(lines);
        return answer('[]');
      }
      if (task !== 'memory-extraction-other') return { success: false, error: 'not asked for here' } as never;
      read.push(lines);
      await held;
      const words = `Telling ${read.length}: the lamp was lit at four.`;
      return answer(JSON.stringify([{ subjectIndex: 1, content: words, summary: words, narrative: words, importance: 0.8, entities: [] }]));
    });
  });
  afterEach(() => letGo());

  async function until(what: () => unknown): Promise<void> {
    for (let tries = 0; !(await what()); tries++) {
      if (tries > 500) throw new Error(`never came: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  /** Claims all that is due, as the dispatcher does, and runs the catch-ups among it. Answers their passes. */
  async function claimAndRun(): Promise<unknown[]> {
    const passes: unknown[] = [];
    const running: Array<Promise<void>> = [];
    for (let job; (job = await repos().backgroundJobs.claimNextJob());) {
      if (!job.payload.pass || job.payload.pass === 'turn') continue;
      passes.push(job.payload.pass);
      running.push(handleMemoryExtraction(job));
    }
    await Promise.all(running);
    return passes.sort();
  }
  /** Until the fold has ended and nothing of the chat waits for it any more. */
  async function untilDue(chatId: string): Promise<void> {
    await until(() => !isContextSummaryFoldInFlight(chatId));
    await until(async () => {
      const { others, episodes } = await jobsOf(chatId);
      return [...others, ...episodes].every((job) => Date.parse(job.scheduledAt) <= Date.now());
    });
  }
  const cursorOf = (chatId: string, pass: 'other-fold' | 'episode-fold') => repos().memoryExtractionCursors.findCursor(chatId, pass);
  const foldedThrough = async (chatId: string) => (await repos().chats.findById(chatId))!.summaryAnchorMessageIds!.at(-1);
  /** The same while the fold is held, with the time to ask a first question. */
  async function claimDuringFold(): Promise<{ readSoFar: Set<string>; catchups: unknown[] }> {
    const claimed = claimAndRun();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const readSoFar = new Set(read.flat());
    letGo();
    return { readSoFar, catchups: await claimed };
  }

  const ways: Array<[string, () => Promise<string>]> = [
    ['the import', async () => (await importOldChat(true, true, said)).chat.id],
    ['queue-memories', async () => {
      const { chat } = await importOldChat(false, true, said);
      await queueMemories(chat.id);
      return chat.id;
    }],
  ];

  it.each(ways)('the catch-up of %s waits for it, then reads only what it left', async (_way, analyze) => {
    const chatId = await analyze();
    await until(() => read.length > 0);
    // Already in the queue, so that a restart does not lose it.
    expect((await jobsOf(chatId)).others).toHaveLength(1);
    expect(await claimDuringFold()).toEqual({ readSoFar: new Set(said.slice(0, 2)), catchups: [] });

    await untilDue(chatId);
    await until(() => jest.mocked(wakeProcessor).mock.calls.length > 0);
    const before = read.length;
    expect(await claimAndRun()).toContain('other-fold');
    expect(new Set(read.slice(before).flat())).toEqual(new Set(said.slice(2)));
    expect(await cursorOf(chatId, 'other-fold')).toBe(await lastLine(chatId));
  });

  it('a second request while it waits adds no second one', async () => {
    const chatId = (await importOldChat(true, true)).chat.id;
    await queueMemories(chatId);
    const { others, episodes } = await jobsOf(chatId);
    expect(others).toHaveLength(1);
    expect(episodes).toHaveLength(1);
    letGo();
    await until(() => !isContextSummaryFoldInFlight(chatId));
  });

  it('a fold that fails leaves it the whole chat to read', async () => {
    summaryFails = true;
    const chatId = (await importOldChat(true, true)).chat.id;
    expect(await claimDuringFold()).toEqual({ readSoFar: new Set(), catchups: [] });
    await untilDue(chatId);
    expect(await claimAndRun()).toContain('other-fold');
    expect(new Set(read.flat())).toEqual(new Set(said));
    expect(await cursorOf(chatId, 'other-fold')).toBe(await lastLine(chatId));
  });

  describe.each(['hybrid', 'turn'] as const)('with observations of others at the grain "%s"', (otherPass) => {
    beforeEach(() => setMemoryExtractionModeSettings(() => ({ otherPass }) as never));

    it.each(ways)('L374: the episodes past its first 240 messages are written by the catch-up of %s, each stretch read once', async (_way, analyze) => {
      said = Array.from({ length: 300 }, (_, i) => `Entry ${i + 1} of the log.`);
      summaryHeld = true;
      const chatId = await analyze();
      // Before the fold has stored its summary there is nothing to read episodes from.
      expect(await claimAndRun()).toEqual([]);
      letGo();
      await untilDue(chatId);
      expect(episodesRead.flat()).toEqual(said.slice(0, 240));

      while ((await claimAndRun()).length > 0);
      const folded = said.slice(0, (await repos().chats.findById(chatId))!.summaryAnchorMessageIds!.length);
      expect(folded.length).toBeGreaterThan(240);
      expect(episodesRead.flat()).toEqual(folded);
      expect(await cursorOf(chatId, 'episode-fold')).toBe(await foldedThrough(chatId));
    });

    it.each(ways)('L374: the episodes the fold lost to a timeout are written by the catch-up of %s', async (_way, analyze) => {
      episodesFail = true;
      summaryHeld = true;
      const chatId = await analyze();
      letGo();
      await untilDue(chatId);
      expect(await cursorOf(chatId, 'episode-fold')).toBeNull();

      episodesFail = false;
      await claimAndRun();
      expect(episodesRead).toEqual([said.slice(0, 2)]);
      expect(await cursorOf(chatId, 'episode-fold')).toBe(await foldedThrough(chatId));
    });
  });
});

it('an import whose title was asked for keeps the chat and the title it came with while the background model is damaged (S1.P15)', async () => {
  const settings = getRawDatabase()!;
  settings.prepare('INSERT OR REPLACE INTO "instance_settings" ("key", "value") VALUES (?, ?)')
    .run('cheapLLMSettings', '{"strategy":"USER_DEFINED","defaultCheapProfileId":7}');
  jest.mocked(executeCheapLLMTask).mockClear();
  try {
    const chatId = (await importOldChat(false, true)).chat.id;
    await whenContextSummaryFoldsSettled(chatId);
    expect(executeCheapLLMTask).not.toHaveBeenCalled();
    expect(await repos().chats.getMessages(chatId)).toHaveLength(SAID.length);
  } finally {
    settings.prepare('DELETE FROM "instance_settings" WHERE "key" = ?').run('cheapLLMSettings');
  }
});

it('an import whose memories were asked for queues no job that would fail while the background model is damaged (S1.P15)', async () => {
  const settings = getRawDatabase()!;
  settings.prepare('INSERT OR REPLACE INTO "instance_settings" ("key", "value") VALUES (?, ?)')
    .run('cheapLLMSettings', '{"strategy":"USER_DEFINED","defaultCheapProfileId":7}');
  try {
    const { chat, memoryJobCount } = await importOldChat(true, false);
    // No count is what makes the wizard offer the dialog, whose refusal names the card.
    expect(memoryJobCount).toBeUndefined();
    expect(await repos().chats.getMessages(chat.id)).toHaveLength(SAID.length);
    const jobs = settings.prepare(`SELECT COUNT(*) AS n FROM "background_jobs" WHERE "type" = 'MEMORY_EXTRACTION' AND json_extract("payload", '$.chatId') = ?`);
    expect(jobs.get(chat.id)).toEqual({ n: 0 });
  } finally {
    settings.prepare('DELETE FROM "instance_settings" WHERE "key" = ?').run('cheapLLMSettings');
  }
});
