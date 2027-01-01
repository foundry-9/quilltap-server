/**
 * Continue Elsewhere while the new chat changes (refactor 5.1, S7.P12). The old
 * conversation goes in with turns of the event loop between, so the new chat
 * can be paused, renamed, joined, spoken in or deleted before the last line is
 * there. What was done stands, and nothing is written for a chat that is gone.
 * A real instance.
 */

// The new chat is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

// An ES module the opening's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { LANE_PRIORITY } from '@/lib/background-jobs/job-lanes';
import { applyChatContinuation } from '@/lib/chat/apply-chat-continuation';
import { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger';
import { replayTranscript } from '@/lib/chat/lines/replay-transcript';
import { castChat } from '@/lib/chat/opening/cast';
import { createChatSchema } from '@/lib/chat/opening/schema';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { ROWS_PER_TRANSCRIPT_BATCH } from '@/lib/database/repositories/chats-transcript.ops';
import { applyDisguiseSelections } from '@/lib/disguises/arrival';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { getRepositories } from '@/lib/repositories/factory';
import type { ChatEvent, MessageEvent } from '@/lib/schemas/types';

/** More than one batch of the replay door. */
const LINES = ROWS_PER_TRANSCRIPT_BATCH + 100;

let instance: RealInstance | undefined;
let profileId: string;
let hesper: string;
let tobiah: string;
let olive: string;
let disguise: { mountPointId: string; path: string };

const repos = () => getRepositories();
const chats = () => repos().chats;
const db = () => getRawDatabase()!;
const seat = (characterId: string, controlledBy: 'llm' | 'user', displayOrder: number) => {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy, connectionProfileId: controlledBy === 'llm' ? profileId : null, status: 'active', isActive: true, displayOrder, hasHistoryAccess: true, createdAt: now, updatedAt: now };
};
type Seat = ReturnType<typeof seat>;
const messagesOf = async (chatId: string) =>
  (await chats().getMessages(chatId)).filter((row): row is MessageEvent => row.type === 'message');
const kindsIn = async (chatId: string) => (await messagesOf(chatId)).flatMap((row) => row.systemKind ?? []);
const renders = (chatId: string) =>
  db().prepare(`SELECT priority FROM background_jobs WHERE type = 'CONVERSATION_RENDER' AND json_extract(payload, '$.chatId') = ?`).all(chatId);

/** A chat of `count` lines between Hesper, Tobiah and the person's Olive, in the middle of a cycle. */
async function longChat(count = LINES) {
  const cast = [seat(hesper, 'llm', 0), seat(tobiah, 'llm', 1), seat(olive, 'user', 2)];
  const { id } = await chats().create({ title: 'The Long Lamp', participants: cast } as never);
  const start = Date.now() - 86_400_000;
  await replayTranscript(chats(), id, Array.from({ length: count }, (_, n) => ({
    id: crypto.randomUUID(), type: 'message', role: n % 2 ? 'ASSISTANT' : 'USER', content: `Line ${n}`, attachments: [],
    participantId: cast[n % 2 ? 0 : 2].id, createdAt: new Date(start + n * 1000).toISOString(),
  }) as never as ChatEvent), { dates: { kind: 'archive' }, rotation: null });
  await chats().update(id, {
    isPaused: false,
    allLLMPauseTurnCount: 3,
    lastTurnParticipantId: cast[2].id,
    activeTypingParticipantId: cast[2].id,
    turnQueue: JSON.stringify([cast[1].id]),
    spokenThisCycleParticipantIds: JSON.stringify([cast[2].id]),
    cycleOrderParticipantIds: JSON.stringify([cast[0].id, cast[1].id]),
  });
  return id;
}

/** Continue the chat with Hesper and Olive, and `act` on the first turn that finds some of the lines in and some not. */
async function continued(act?: (chatId: string, seats: Seat[]) => Promise<unknown>) {
  const sourceChatId = await longChat();
  const seats = [seat(hesper, 'llm', 0), seat(olive, 'user', 1)];
  const { id } = await chats().create({ title: 'The Next Room', participants: seats } as never);
  const landed = db().prepare(`SELECT COUNT(*) AS n FROM chat_messages WHERE chatId = ? AND qt_text(content) LIKE 'Line %'`);
  let acted: Promise<unknown> | undefined;
  let running = true;
  const look = () => {
    if (!running || acted || !act) return;
    const { n } = landed.get(id) as { n: number };
    if (n > 0 && n < LINES) acted = act(id, seats);
    else setImmediate(look);
  };
  setImmediate(look);
  const result = await applyChatContinuation({ newChatId: id, sourceChatId, sourceLedger: EMPTY_DISGUISE_LEDGER, userId: SINGLE_USER_ID, repos: repos() })
    .finally(() => { running = false; });
  if (act) expect(acted).toBeDefined();
  await acted;
  return { id, sourceChatId, seats, result };
}

beforeAll(async () => {
  instance = await startRealInstance('continue-elsewhere-meanwhile', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  const make = async (name: string) => (await repos().characters.create({ name, description: 'Of the company.' } as never)).id;
  [hesper, tobiah, olive] = [await make('Hesper'), await make('Tobiah'), await make('Olive')];
  const shelf = (await resolveDisguiseLocation('character', hesper, repos(), { ensure: true }))!;
  await createDisguise(shelf, { name: 'Count Orlov' } as never);
  disguise = { mountPointId: shelf.mountPointId, path: 'Disguises/Count Orlov.md' };
}, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

describe('with nothing happening meanwhile', () => {
  it('carries the lines in order below the link, and whose turn it is, and dates the chat to now', async () => {
    const before = new Date().toISOString();
    const { id, seats, result } = await continued();
    expect(result).toMatchObject({ replayedMessageCount: LINES, postedSourceTailBubble: true, leftBehindCharacterIds: [tobiah], newChatGone: false });
    const rows = await messagesOf(id);
    expect(rows.map((row) => row.systemKind ?? row.content)).toEqual([
      'continuation-from', ...Array.from({ length: LINES }, (_, n) => `Line ${n}`), rows.at(-1)!.systemKind,
    ]);
    const chat = (await chats().findById(id))!;
    expect(chat).toMatchObject({
      messageCount: LINES + 2, isPaused: false, allLLMPauseTurnCount: 3,
      lastTurnParticipantId: seats[1].id, activeTypingParticipantId: seats[1].id,
      turnQueue: '[]',
      spokenThisCycleParticipantIds: JSON.stringify([seats[1].id]),
      cycleOrderParticipantIds: JSON.stringify([seats[0].id]),
    });
    expect(chat.lastMessageAt! >= before).toBe(true);
  }, 240_000);

  it('leaves out one line that a constraint refuses, and carries the rest', async () => {
    const real = db();
    const prepare = real.prepare.bind(real);
    let asked = 0;
    const sourceChatId = await longChat(10);
    const { id } = await chats().create({ title: 'The Next Room', participants: [seat(hesper, 'llm', 0), seat(olive, 'user', 1)] } as never);
    jest.spyOn(real, 'prepare').mockImplementation(((sql: string) => {
      // The first is the link.
      if (/^\s*INSERT INTO "chat_messages"/.test(sql) && ++asked === 4) throw sqliteError('SQLITE_CONSTRAINT_FOREIGNKEY');
      return prepare(sql);
    }) as never);
    const result = await applyChatContinuation({ newChatId: id, sourceChatId, sourceLedger: EMPTY_DISGUISE_LEDGER, userId: SINGLE_USER_ID, repos: repos() });
    expect(result).toMatchObject({ replayedMessageCount: 9, postedSourceTailBubble: true });
  }, 240_000);
});

describe('while the lines go in', () => {
  it('a pause and a turn that were taken stand', async () => {
    const { id, seats } = await continued(async (chatId, [first]) => {
      await chats().update(chatId, { isPaused: true, lastTurnParticipantId: first.id, allLLMPauseTurnCount: 7 });
      await chats().addMessage(chatId, {
        id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content: 'Said meanwhile.', attachments: [],
        participantId: first.id, createdAt: new Date().toISOString(),
      } as never);
    });
    expect(await chats().findById(id)).toMatchObject({
      isPaused: true, lastTurnParticipantId: seats[0].id, allLLMPauseTurnCount: 7,
      // Everybody has spoken now, so the next cycle has begun with the speaker.
      spokenThisCycleParticipantIds: JSON.stringify([seats[0].id]),
      cycleOrderParticipantIds: '[]',
    });
  }, 240_000);

  it('a character who joined is not named as left behind', async () => {
    const { result, id } = await continued((chatId) => chats().addParticipant(chatId, {
      type: 'CHARACTER', characterId: tobiah, controlledBy: 'llm', connectionProfileId: profileId,
      displayOrder: 2, isActive: true, status: 'active',
    } as never));
    expect(result.leftBehindCharacterIds).toEqual([]);
    expect((await chats().findById(id))!.participants.map((p) => p.characterId)).toEqual([hesper, olive, tobiah]);
  }, 240_000);

  it('a rename is what the link in the old chat says', async () => {
    const { sourceChatId } = await continued((chatId) => chats().update(chatId, { title: 'The Renamed Room' }));
    const link = (await messagesOf(sourceChatId)).find((row) => row.systemKind === 'continuation-to')!;
    expect(link.content).toContain('The Renamed Room');
  }, 240_000);

  it('a deletion ends it: no line is stored for the chat, and the old chat gets no link to it', async () => {
    const { id, sourceChatId, result } = await continued((chatId) => chats().delete(chatId));
    expect(await messagesOf(id)).toHaveLength(0);
    expect(await kindsIn(sourceChatId)).toEqual([]);
    expect(result).toMatchObject({ newChatGone: true, postedSourceTailBubble: false, leftBehindCharacterIds: [] });
  }, 240_000);
});

describe('from the New Chat dialog', () => {
  const llm = (characterId: string) => ({ type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId });
  const cast = async (sourceChatId: string, more: object = {}) => castChat(createChatSchema.parse({
    continuationFromChatId: sourceChatId,
    participants: [llm(hesper), { type: 'CHARACTER', characterId: olive, controlledBy: 'user' }],
    ...more,
  }), { userId: SINGLE_USER_ID, repos: repos() });
  const chosen = () => ({ disguiseSelections: [{ characterId: hesper, mode: 'chosen', disguise }] });

  it('the new chat is queued once for conversation search, after its disguises are on', async () => {
    const created = jest.spyOn(repos().backgroundJobs, 'create');
    const recorded = jest.spyOn(repos().disguiseTimeline, 'record');
    const result = await cast(await longChat(10), chosen());
    if (!result.ok) throw new Error(result.refusal.message);
    expect(renders(result.chat.id)).toEqual([{ priority: LANE_PRIORITY.backfill }]);
    const queued = created.mock.calls.findIndex(([job]) => job.type === 'CONVERSATION_RENDER');
    expect(recorded).toHaveBeenCalled();
    expect(created.mock.invocationCallOrder[queued]).toBeGreaterThan(recorded.mock.invocationCallOrder.at(-1)!);
  }, 240_000);

  it('a chat that got none of the old lines is not queued', async () => {
    const result = await cast(await longChat(0));
    if (!result.ok) throw new Error(result.refusal.message);
    expect(renders(result.chat.id)).toEqual([]);
  }, 240_000);

  it('a queue that refuses it does not fail the chat', async () => {
    const sourceChatId = await longChat(10);
    jest.spyOn(repos().backgroundJobs, 'create').mockRejectedValue(new Error('database is locked'));
    const result = await cast(sourceChatId);
    if (!result.ok) throw new Error(result.refusal.message);
    expect(renders(result.chat.id)).toEqual([]);
    expect(await kindsIn(sourceChatId)).toContain('continuation-to');
  }, 240_000);

  /** Cast, and `act` on the new chat on the first turn that finds some of the lines in and some not. */
  async function castWhile(sourceChatId: string, act: (chatId: string) => Promise<unknown>, more: object) {
    const before = JSON.stringify((await chats().findAll()).map((chat) => chat.id));
    const filling = db().prepare(`SELECT chatId, COUNT(*) AS n FROM chat_messages WHERE chatId NOT IN (SELECT value FROM json_each(?)) GROUP BY chatId`);
    let acted: { chatId: string; done: Promise<unknown> } | undefined;
    let running = true;
    const look = () => {
      if (!running || acted) return;
      const row = filling.get(before) as { chatId: string; n: number } | undefined;
      if (row && row.n > 1 && row.n < LINES) acted = { chatId: row.chatId, done: act(row.chatId) };
      else setImmediate(look);
    };
    setImmediate(look);
    const result = await cast(sourceChatId, more).finally(() => { running = false; });
    if (!acted) throw new Error('The new chat was never seen half filled');
    await acted.done;
    return { result, chatId: acted.chatId };
  }

  it('a chat deleted meanwhile is refused, and nothing is recorded or queued for it', async () => {
    const sourceChatId = await longChat();
    const { result, chatId: deleted } = await castWhile(sourceChatId, (chatId) => chats().delete(chatId), chosen());

    expect(db().prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE chatId = ?').get(deleted)).toEqual({ n: 0 });
    expect(db().prepare('SELECT COUNT(*) AS n FROM chat_disguise_timeline WHERE chatId = ?').get(deleted)).toEqual({ n: 0 });
    expect(renders(deleted)).toEqual([]);
    expect(await kindsIn(sourceChatId)).toEqual([]);
    expect(result).toEqual({
      ok: false, refusal: { status: 404, message: 'The new chat was deleted while the old conversation was being copied into it.' },
    });
  }, 240_000);

  it('a cast in disguise is named by the disguise when nobody renames the chat', async () => {
    const result = await cast(await longChat(10), chosen());
    if (!result.ok) throw new Error(result.refusal.message);
    expect((await chats().findById(result.chat.id))!.title).toBe('Chat with Count Orlov');
  }, 240_000);

  it.each([
    ['another name', 'The Renamed Room'],
    // Kept by hand: only the flag tells it from the name casting gave.
    ['the name it has', 'Chat with Hesper'],
  ])('a rename to %s stands over the name a chosen disguise would give', async (_what, title) => {
    const sourceChatId = await longChat();
    const { result, chatId } = await castWhile(
      sourceChatId, (id) => chats().update(id, { title, isManuallyRenamed: true }), chosen(),
    );
    expect(result).toMatchObject({ ok: true, chat: { id: chatId, title } });
    expect((await chats().findById(chatId))!.title).toBe(title);
  }, 240_000);

  it('a rename stands over the name a carried disguise would give', async () => {
    const sourceChatId = await longChat();
    const source = (await chats().findById(sourceChatId))!;
    await applyDisguiseSelections(repos(), source, [{
      characterId: hesper, participant: source.participants[0], selection: { characterId: hesper, mode: 'chosen', disguise } as never,
    }], { source: 'chat-start' });
    const { chatId } = await castWhile(
      sourceChatId, (id) => chats().update(id, { title: 'The Renamed Room', isManuallyRenamed: true }), {},
    );
    expect(db().prepare('SELECT COUNT(*) AS n FROM chat_disguise_timeline WHERE chatId = ?').get(chatId)).toEqual({ n: 1 });
    expect((await chats().findById(chatId))!.title).toBe('The Renamed Room');
  }, 240_000);

  it('a new chat that could not be read is not taken for a deleted one: its disguise is recorded', async () => {
    const sourceChatId = await longChat(10);
    const real = db();
    const prepare = real.prepare.bind(real);
    let locked = false;
    jest.spyOn(real, 'prepare').mockImplementation(((sql: string) => {
      if (locked && /^\s*SELECT\b[^]*\bFROM "chats"/.test(sql)) throw sqliteError('SQLITE_BUSY');
      return prepare(sql);
    }) as never);
    // The read of the new chat that follows the copy's read of the old one.
    const findById = chats().findById.bind(chats());
    let created = false;
    let previous: string | undefined;
    let failures = 0;
    const create = chats().create.bind(chats());
    jest.spyOn(chats(), 'create').mockImplementation(async (...args) => {
      const chat = await create(...args);
      created = true;
      return chat;
    });
    jest.spyOn(chats(), 'findById').mockImplementation(async (id) => {
      locked = created && failures === 0 && previous === sourceChatId && id !== sourceChatId;
      if (locked) failures++;
      previous = created ? id : undefined;
      try { return await findById(id); } finally { locked = false; }
    });

    const result = await cast(sourceChatId, chosen());
    jest.restoreAllMocks();
    expect(failures).toBe(1);
    if (!result.ok) throw new Error(result.refusal.message);
    expect(db().prepare('SELECT disguiseName FROM chat_disguise_timeline WHERE chatId = ?').all(result.chat.id)).toEqual([{ disguiseName: 'Count Orlov' }]);
    expect((await chats().getOpeningState(result.chat.id)).state).toBe('pending');
    // Nothing was copied, and the old chat does not say that it was.
    expect(renders(result.chat.id)).toEqual([]);
    expect(await kindsIn(sourceChatId)).toEqual([]);
  }, 240_000);
});
