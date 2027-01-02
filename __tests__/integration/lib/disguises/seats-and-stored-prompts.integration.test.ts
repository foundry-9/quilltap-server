/**
 * Seats and stored prompts under changes that overlap or are refused: what is
 * stored is of the chat as it is, and a seat that is not saved changes nothing
 * else. A real instance.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// An ES module the opening's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { loadUserBinding } from '@/lib/characters/outward';
import { executeCascadeDelete } from '@/lib/cascade-delete';
import { applyChatMerge } from '@/lib/chat/apply-chat-merge';
import { buildTurnSystemPrompt } from '@/lib/chat/context/turn-system-prompt';
import { castChat } from '@/lib/chat/opening/cast';
import { createChatSchema } from '@/lib/chat/opening/schema';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { putOnDisguise } from '@/lib/disguises/wear';
import { mapRouteError } from '@/lib/api/middleware/map-error';
import { enqueueAutonomousRoomTurn } from '@/lib/background-jobs/queue-service';
import { recompileCharacterSeats } from '@/lib/services/system-prompt-compiler/character-fanout';
import { getRepositories } from '@/lib/repositories/factory';
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler';
import { buildSystemPrompt } from '@/lib/chat/context/system-prompt-builder';
import { createCharacterSubprompt } from '@/lib/subprompts/subprompts';
import { handlePost } from '@/server/routes/v1/characters/[id]/handlers/post';
import { handlePut } from '@/server/routes/v1/characters/[id]/handlers/put';
import {
  handleAddParticipantAction,
  handleImpersonate,
  handleRebuildSystemPromptAction,
  handleRemoveParticipantAction,
  handleUpdateParticipantAction,
} from '@/server/routes/v1/chats/[id]/actions/participants';
import { handleSetScenario } from '@/server/routes/v1/chats/[id]/actions/scenario';

let instance: RealInstance | undefined;
let profileId: string;
let hesper: string;
let tobiah: string;
let olive: string;
let pell: string;
let wick: string;
let disguise: { mountPointId: string; path: string };

const repos = () => getRepositories();
const chats = () => repos().chats;
const db = () => getRawDatabase()!;
const played = () => [olive, pell];
const seat = (characterId: string, displayOrder: number) => {
  const now = new Date().toISOString();
  const controlledBy = played().includes(characterId) ? 'user' : 'llm';
  return { id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy, connectionProfileId: controlledBy === 'llm' ? profileId : null, status: 'active', isActive: true, displayOrder, hasHistoryAccess: true, createdAt: now, updatedAt: now };
};
const room = async (...cast: string[]) =>
  (await chats().create({ title: 'The Long Lamp', participants: cast.map(seat) } as never)).id;
const chatOf = async (chatId: string) => (await chats().findById(chatId))!;
const seatOf = async (chatId: string, characterId: string) =>
  (await chatOf(chatId)).participants.find((p) => p.characterId === characterId && p.status !== 'removed');
const wornBy = async (chatId: string, characterId: string) => {
  const seated = await seatOf(chatId, characterId);
  return seated ? (await loadDisguiseLedger(chatId)).currentWearing(seated.id)?.snapshot.name ?? 'nothing' : 'not seated';
};
const wear = async (chatId: string, characterId: string) =>
  putOnDisguise({ chatId, participantId: (await seatOf(chatId, characterId))!.id, disguise, announce: 'none', dress: false } as never);
const ask = (body: object) => ({ json: async () => body }) as never;
const context = () => ({ user: { id: SINGLE_USER_ID }, repos: repos() }) as never;
const add = async (chatId: string, characterId: string, more: object = {}) => handleAddParticipantAction(
  ask({ type: 'CHARACTER', characterId, ...(played().includes(characterId) ? { controlledBy: 'user' } : { connectionProfileId: profileId }), ...more }),
  chatId, await chatOf(chatId), context(),
);
const remove = async (chatId: string, characterId: string) =>
  handleRemoveParticipantAction(ask({ participantId: (await seatOf(chatId, characterId))!.id }), chatId, await chatOf(chatId), context());
const chosen = (characterId: string, ref = disguise) => ({ characterId, mode: 'chosen', disguise: ref });
const cast = (characterIds: string[], more: object = {}) => castChat(createChatSchema.parse({
  participants: characterIds.map((characterId) => (played().includes(characterId)
    ? { type: 'CHARACTER', characterId, controlledBy: 'user' }
    : { type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId })),
  ...more,
}), { userId: SINGLE_USER_ID, repos: repos() });

/** The stored prompts of a chat, as text. */
const stored = async (chatId: string) => JSON.stringify((await chatOf(chatId)).compiledIdentityStacks ?? 'none');
/** The system prompt the next turn of a seat would send. */
const nextPrompt = async (chatId: string, characterId: string) => {
  const chat = await chatOf(chatId);
  return (await buildTurnSystemPrompt({
    provider: 'OPENAI',
    userId: SINGLE_USER_ID,
    character: (await repos().characters.findById(characterId))!,
    userCharacter: await loadUserBinding(chat),
    chat,
    respondingParticipant: chat.participants.find((p) => p.characterId === characterId),
    budgetTokens: 100_000,
    warnings: [],
  })).prompt;
};

/** Run `work` while a trigger refuses each write that `on` describes. */
async function whileRefused<T>(on: string, work: () => Promise<T>): Promise<{ result?: T; error?: Error }> {
  db().exec(`CREATE TRIGGER refuse_it ${on} BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
  try {
    return { result: await work() };
  } catch (error) {
    return { error: error as Error };
  } finally {
    db().exec('DROP TRIGGER refuse_it');
  }
}
const LEDGER_WRITES = 'BEFORE INSERT ON chat_disguise_timeline';

/** Run `act` once for each read that matches, with that one failing; the last run has none. */
async function eachRead(
  matches: RegExp,
  act: () => Promise<() => Promise<unknown>>,
  check: (error: Error | undefined) => Promise<void>,
) {
  for (let nth = 1; ; nth++) {
    const work = await act();
    const { hits, error } = await whileReadsFail(db(), (sql) => matches.test(sql), work, nth);
    await check(error);
    if (hits < nth) return nth - 1;
  }
}

beforeAll(async () => {
  instance = await startRealInstance('seats-and-stored-prompts', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  profileId = (await repos().connections.create({ name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {} } as never)).id;
  const make = async (name: string, more: object = {}) => (await repos().characters.create({ name, description: 'Of the company.', ...more } as never)).id;
  hesper = await make('Hesper');
  tobiah = await make('Tobiah', { personality: 'An old friend of {{user}}. The scene: {{scenario}}' });
  olive = await make('Olive');
  pell = await make('Pell');
  wick = await make('Wick');
  const shelf = (await resolveDisguiseLocation('general', null as never, repos(), { ensure: true }))!;
  await createDisguise(shelf, { name: 'Count Orlov' } as never);
  disguise = { mountPointId: shelf.mountPointId, path: 'Disguises/Count Orlov.md' };
}, 240_000);
afterAll(async () => { await instance?.stop(); });

const readAt = (nth: number, matches: RegExp, act: () => void) => {
  // `act` runs in the middle of somebody else's call, right before its nth
  // matching statement. Nothing can run inside a transaction, whose body is synchronous.
  const real = db().prepare.bind(db());
  let seen = 0;
  let done = false;
  const run = () => { if (!done) { done = true; act(); } };
  (db() as { prepare: unknown }).prepare = (sql: string) => {
    if (!done && !db().inTransaction && matches.test(sql) && ++seen === nth) run();
    return real(sql);
  };
  return { undo: () => { delete (db() as { prepare?: unknown }).prepare; run(); } };
};
/** A ledger row that puts the seat in the disguise, written at once. */
const dressNow = (chatId: string, participantId: string, from: object) => () => {
  void repos().disguiseTimeline.record({ ...from, id: undefined, chatId, participantId, effectiveAt: new Date().toISOString() } as never);
};
/** An `on` row to copy. */
const aRow = async () => {
  const other = await room(hesper, olive);
  await wear(other, olive);
  return (await loadDisguiseLedger(other)).rows[0];
};
/** Hold the first `findById` of the character until `goOn`. */
function holdCharacter(characterId: string) {
  const findById = repos().characters.findById.bind(repos().characters);
  let goOn!: () => void;
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => { goOn = resolve; });
  const held = new Promise<void>((resolve) => { reached = resolve; });
  let first = true;
  const spy = jest.spyOn(repos().characters, 'findById').mockImplementation((async (id: string) => {
    const character = await findById(id);
    if (first && id === characterId) { first = false; reached(); await waiting; }
    return character;
  }) as never);
  return { held, goOn, undo: () => spy.mockRestore() };
}
const compiled = async (...cast: string[]) => {
  const chatId = await room(...cast);
  await compileAllIdentityStacks(await chatOf(chatId));
  return chatId;
};
const stackOf = async (chatId: string, characterId: string) => {
  const { compiledIdentityStacks, participants } = await chatOf(chatId);
  const { stacks } = (compiledIdentityStacks ?? { stacks: {} }) as unknown as { stacks: Record<string, string> };
  return stacks[participants.find((p) => p.characterId === characterId)!.id] ?? 'none';
};
const setScene = (chatId: string, scenario: string) => handleSetScenario(ask({ scenario }), chatId, context());

describe('the order of a compile and a change', () => {
  it('a change right before the compile writes is not written over', async () => {
    const row = await aRow();
    const chatId = await room(tobiah, olive);
    const player = (await seatOf(chatId, olive))!.id;
    // The statements on the chats once the last character is read are the write's own.
    const hold = holdCharacter(tobiah);
    const compiling = compileAllIdentityStacks(await chatOf(chatId));
    await hold.held;
    const hook = readAt(1, /"chats"/, dressNow(chatId, player, row));
    hold.goOn();
    await compiling;
    hook.undo();
    hold.undo();
    expect(await wornBy(chatId, olive)).toBe('Count Orlov');
    expect(await stackOf(chatId, tobiah)).toBe('none');
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Count Orlov');
  });

  it('an overtaken compile leaves the newer stacks', async () => {
    const chatId = await compiled(tobiah, olive);
    const hold = holdCharacter(tobiah);
    const first = compileAllIdentityStacks(await chatOf(chatId));
    await hold.held;
    await setScene(chatId, 'A windy pier.');
    expect(await stackOf(chatId, tobiah)).toContain('windy pier');
    hold.goOn();
    await first;
    hold.undo();
    expect(await stackOf(chatId, tobiah)).toContain('windy pier');
  });

  it.each([
    ['its chats are compiled again', (id: string) => recompileCharacterSeats(id, { reason: 'a test' })],
    ['its prompt is built again by hand', async (id: string, chatId: string) =>
      handleRebuildSystemPromptAction(ask({ participantId: (await seatOf(chatId, id))!.id }), chatId, context())],
  ] as const)('a compile that read the character before an edit does not write over the one after it: %s', async (_what, again) => {
    const quill = (await repos().characters.create({ name: 'Quill', description: 'Of the company.', personality: 'Patient.' } as never)).id;
    const chatId = await compiled(quill, olive);
    const hold = holdCharacter(quill);
    const first = compileAllIdentityStacks(await chatOf(chatId));
    await hold.held;
    await repos().characters.update(quill, { personality: 'Impatient at last.' } as never);
    await again(quill, chatId);
    expect(await stackOf(chatId, quill)).toContain('Impatient at last');
    hold.goOn();
    await first;
    hold.undo();
    expect(await stackOf(chatId, quill)).toContain('Impatient at last');
  });

  it('a seat changed while another change drops the stacks brings none of them back', async () => {
    const row = await aRow();
    const chatId = await compiled(tobiah, hesper, olive);
    const player = (await seatOf(chatId, olive))!.id;
    expect(await stackOf(chatId, tobiah)).toContain('friend of Olive');
    const other = (await seatOf(chatId, hesper))!.id;
    const hook = readAt(3, /^\s*SELECT[^]*FROM "chats"/, dressNow(chatId, player, row));
    await chats().updateParticipant(chatId, other, { selectedSubpromptIds: ['terse'] });
    hook.undo();
    expect(await wornBy(chatId, olive)).toBe('Count Orlov');
    expect(await stored(chatId)).toBe('"none"');
  });

  it('a prompt asked to be built again is built from the chat as it is', async () => {
    const chatId = await compiled(tobiah, olive);
    const findById = chats().findById.bind(chats());
    let goOn!: () => void;
    const waiting = new Promise<void>((resolve) => { goOn = resolve; });
    const seat = (await seatOf(chatId, tobiah))!.id;
    const spy = jest.spyOn(chats(), 'findById').mockImplementationOnce((async (id: string) => {
      const chat = await findById(id);
      await waiting;
      return chat;
    }) as never);
    const rebuilding = handleRebuildSystemPromptAction(ask({ participantId: seat }), chatId, context());
    await setScene(chatId, 'A windy pier.');
    goOn();
    await rebuilding;
    spy.mockRestore();
    expect(await stackOf(chatId, tobiah)).toContain('windy pier');
  });
});

describe('the next turn of a seat', () => {
  const put = async (id: string, body: object) => {
    const response = await handlePut({ url: `http://localhost/api/v1/characters/${id}`, json: async () => body, headers: new Headers() } as never, context(), id);
    expect(response.status).toBe(200);
  };

  it("has an edit of the character, and of the operator's own, whatever is stored", async () => {
    const quill = (await repos().characters.create({ name: 'Quill', description: 'Of the company.', personality: 'Patient with {{user}}, who is {{persona}}.' } as never)).id;
    const wren = (await repos().characters.create({ name: 'Wren', description: 'a diver', controlledBy: 'user' } as never)).id;
    const chatId = (await chats().create({ title: 'Two at the table', participants: [
      seat(quill, 0), { ...seat(wren, 1), controlledBy: 'user', connectionProfileId: null },
    ] } as never)).id;
    await compileAllIdentityStacks(await chatOf(chatId));
    expect(await nextPrompt(chatId, quill)).toContain('Patient with Wren, who is a diver.');
    await put(wren, { description: 'a retired diver' });
    expect(await nextPrompt(chatId, quill)).toContain('Patient with Wren, who is a retired diver.');
    await put(quill, { personality: 'Impatient at last.' });
    expect(await nextPrompt(chatId, quill)).toContain('Impatient at last.');
  });

  it('names a character of the operator that has just been added', async () => {
    const chatId = await compiled(hesper, tobiah);
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of User');
    expect((await add(chatId, olive)).ok).toBe(true);
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Olive');
  });

  it.each([
    ['alone with the operator', () => [tobiah, olive], false],
    ['in a room', () => [tobiah, hesper, olive, pell], false],
    ['with nobody of the operator', () => [tobiah, hesper], false],
    ['before an operator in a disguise', () => [tobiah, hesper, olive], true],
  ] as const)('is byte for byte the one built from the stored stack: %s', async (_what, company, disguised) => {
    const { id: terse } = await createCharacterSubprompt(tobiah, { title: 'Terse', content: 'Answer {{user}} in one line.' });
    const chatId = await room(...company());
    await chats().updateParticipant(chatId, (await seatOf(chatId, tobiah))!.id, { selectedSubpromptIds: [terse] });
    await setScene(chatId, 'A windy pier.');
    if (disguised) await wear(chatId, olive);
    await compileAllIdentityStacks(await chatOf(chatId));
    const chat = await chatOf(chatId);
    const held = await stackOf(chatId, tobiah);
    expect(held).toContain('in one line');
    expect(held).toContain(disguised ? 'friend of Count Orlov' : company().includes(olive) ? 'friend of Olive' : 'friend of User');
    expect(await nextPrompt(chatId, tobiah)).toBe(buildSystemPrompt({
      character: (await repos().characters.findById(tobiah))!,
      userCharacter: await loadUserBinding(chat),
      scenarioText: chat.scenarioText,
      precompiledIdentityStack: held,
    }));
  });
});

describe('storing what was compiled', () => {
  const VERSION = 7;
  const merge = { since: null, whole: false };
  const store = async (chatId: string, was: object | null, seats: Record<string, string | null>, options = merge) => {
    await chats().update(chatId, { compiledIdentityStacks: was } as never);
    return { outcome: await chats().storeIdentityStacks(chatId, VERSION, seats, options), now: (await chatOf(chatId)).compiledIdentityStacks ?? null };
  };

  it.each([
    ['is merged into the map of its version', { version: 7, stacks: { b: 'B', c: 'C' } }, { a: 'A', c: null }, { version: 7, stacks: { b: 'B', a: 'A' } }],
    ['discards a map of another version', { version: 6, stacks: { b: 'B' } }, { a: 'A' }, { version: 7, stacks: { a: 'A' } }],
    ['discards a map without a version', { b: 'B' }, { a: 'A' }, { version: 7, stacks: { a: 'A' } }],
    ['leaves null when nothing is left', { version: 7, stacks: { a: 'A' } }, { a: null }, null],
  ])('one seat %s', async (_what, was, seats, now) => {
    expect(await store(await room(tobiah, olive), was, seats as never)).toEqual({ outcome: 'stored', now });
  });

  it('every seat at once replaces what is there, and a chat that is gone says so', async () => {
    const chatId = await room(tobiah, olive);
    expect(await store(chatId, { version: 7, stacks: { b: 'B' } }, { a: 'A', c: null }, { since: null, whole: true })).toEqual({ outcome: 'stored', now: { version: 7, stacks: { a: 'A' } } });
    expect(await chats().storeIdentityStacks(crypto.randomUUID(), VERSION, { a: 'A' }, merge)).toBe('gone');
  });
});

/** What the route answers, or what the error it throws is answered with. */
async function answerOf(work: () => Promise<Response>): Promise<{ status: number; code: string | null }> {
  const response = await work().catch((error: unknown) => mapRouteError(error, new Request('http://localhost/api/v1/chats')) as Response);
  const { code } = response.ok ? { code: null } : await response.json();
  return { status: response.status, code: code ?? null };
}
const CHAT_READS = /FROM "chats"/;
const UNREAD = { status: 503, code: 'READ_FAILED' };
const DONE = { status: 200, code: null };

it('a prompt asked to be built again says so when the chat cannot be read', async () => {
  const answers: object[] = [];
  let answer: object;
  const reads = await eachRead(CHAT_READS, async () => {
    const chatId = await compiled(tobiah, olive);
    const { id } = (await seatOf(chatId, tobiah))!;
    return async () => { answer = await answerOf(() => handleRebuildSystemPromptAction(ask({ participantId: id }), chatId, context())); };
  }, async () => { answers.push(answer); });
  // The route's read, the compiler's and the store's; the last read is only for the answer.
  expect(reads).toBe(4);
  expect(answers).toEqual([UNREAD, UNREAD, UNREAD, DONE, DONE]);
});

it('a removed seat that is made active again has its prompt compiled', async () => {
  const chatId = await compiled(hesper, tobiah, olive);
  const { id } = (await seatOf(chatId, tobiah))!;
  await remove(chatId, tobiah);
  expect(await stackOf(chatId, tobiah)).toBe('none');
  await handleUpdateParticipantAction(ask({ participantId: id, status: 'active' }), chatId, context());
  expect(await stackOf(chatId, tobiah)).toContain('You are Tobiah');
});

it("archiving and waking the player's character compile the prompts again", async () => {
  const wren = (await repos().characters.create({ name: 'Wren', description: 'Of the company.', controlledBy: 'user' } as never)).id;
  const at = new Date().toISOString();
  const two = (await chats().create({ title: 'Two at the table', participants: [
    { ...seat(tobiah, 0) }, { ...seat(tobiah, 1), id: crypto.randomUUID(), characterId: wren, controlledBy: 'user', connectionProfileId: null }, { ...seat(olive, 2) },
  ].map((one) => ({ ...one, updatedAt: at })) } as never)).id;
  await compileAllIdentityStacks(await chatOf(two));
  expect(await stackOf(two, tobiah)).toContain('friend of Wren');
  const act = async (action: 'archive' | 'rehydrate') => {
    const response = await handlePost({ url: `http://localhost/api/v1/characters/${wren}?action=${action}`, json: async () => ({}), headers: new Headers() } as never, context(), wren);
    expect(response.status).toBe(200);
  };
  await act('archive');
  expect(await stackOf(two, tobiah)).toContain('friend of Olive');
  await act('rehydrate');
  expect(await stackOf(two, tobiah)).toContain('friend of Wren');
}, 120_000);

describe('an autonomous room', () => {
  const SEAT_WRITES = 'BEFORE UPDATE OF participants ON chats';
  const take = (chatId: string, more: object = {}) => add(chatId, olive, { convertToSalon: true, ...more });
  const autonomous = async (...cast: string[]) => {
    const chatId = await room(...cast);
    await chats().update(chatId, { chatType: 'autonomous', scheduleCron: '0 9 * * *', runState: 'idle' } as never);
    return chatId;
  };
  const kindOf = async (chatId: string) => { const { chatType, scheduleCron } = await chatOf(chatId); return { chatType, scheduleCron: scheduleCron ?? null }; };
  const told = async (chatId: string) => (await chats().getMessages(chatId)).filter((row) => row.type === 'message' && row.systemKind === 'room-converted').length;

  it.each([
    ['a new seat in a disguise', false, LEDGER_WRITES, true],
    ['a returning seat in a disguise', true, LEDGER_WRITES, true],
    ['a plain new seat', false, SEAT_WRITES, false],
    ['a plain returning seat', true, SEAT_WRITES, false],
  ])('stays one when %s is not saved, and is converted when it is', async (_what, returning, refused, dressed) => {
    const chatId = await autonomous(hesper, tobiah, ...(returning ? [olive] : []));
    if (returning) await chats().updateParticipant(chatId, (await seatOf(chatId, olive))!.id, { status: 'removed', isActive: false } as never);
    const more = dressed ? { disguiseSelection: chosen(olive) } : {};
    const { error } = await whileRefused(refused, () => take(chatId, more));
    expect(error).toBeDefined();
    expect({ seat: await wornBy(chatId, olive), ...(await kindOf(chatId)), told: await told(chatId) })
      .toEqual({ seat: 'not seated', chatType: 'autonomous', scheduleCron: '0 9 * * *', told: 0 });
    expect((await take(chatId, more)).ok).toBe(true);
    expect({ seat: await wornBy(chatId, olive), ...(await kindOf(chatId)), told: await told(chatId) })
      .toEqual({ seat: dressed ? 'Count Orlov' : 'nothing', chatType: 'salon', scheduleCron: null, told: 1 });
  });

  it.each([
    ['handed over', 'BEFORE UPDATE OF participants ON chats', (chatId: string, participantId: string) =>
      handleUpdateParticipantAction(ask({ participantId, controlledBy: 'user', convertToSalon: true }), chatId, context())],
    ['taken over', 'BEFORE UPDATE OF impersonatingParticipantIds ON chats', async (chatId: string, participantId: string) =>
      handleImpersonate(ask({ participantId, convertToSalon: true }), chatId, await chatOf(chatId), context())],
  ] as const)('stays one when a seat could not be %s', async (_what, refused, act) => {
    const chatId = await autonomous(hesper, tobiah);
    const { id } = (await seatOf(chatId, hesper))!;
    expect((await whileRefused(refused, () => act(chatId, id))).error).toBeDefined();
    expect(await kindOf(chatId)).toEqual({ chatType: 'autonomous', scheduleCron: '0 9 * * *' });
    await act(chatId, id);
    expect(await kindOf(chatId)).toEqual({ chatType: 'salon', scheduleCron: null });
  });

  const handOver = (chatId: string, participantId: string, more: object = {}) =>
    handleUpdateParticipantAction(ask({ participantId, controlledBy: 'user', convertToSalon: true, ...more }), chatId, context());
  /** The four ways the operator takes a seat, each of a chat as its caller read it. */
  const ways = [
    ['a new seat', async (chatId: string) => { const chat = await chatOf(chatId); return () => addTo(chat, olive); }],
    ['a returning seat', async (chatId: string) => {
      await chats().updateParticipant(chatId, (await seatOf(chatId, wick))!.id, { status: 'removed', isActive: false } as never);
      const chat = await chatOf(chatId);
      return () => addTo(chat, wick);
    }],
    ['a seat handed over', async (chatId: string) => {
      const chat = await chatOf(chatId);
      const { id } = (await seatOf(chatId, hesper))!;
      return async () => {
        const spy = jest.spyOn(chats(), 'findById').mockResolvedValueOnce(chat);
        try { return await handOver(chatId, id); } finally { spy.mockRestore(); }
      };
    }],
    ['a seat spoken for', async (chatId: string) => {
      const chat = await chatOf(chatId);
      const { id } = (await seatOf(chatId, hesper))!;
      return () => handleImpersonate(ask({ participantId: id, convertToSalon: true }), chatId, chat, context());
    }],
  ] as const;
  const addTo = (chat: Awaited<ReturnType<typeof chatOf>>, characterId: string) => handleAddParticipantAction(
    ask({ type: 'CHARACTER', characterId, controlledBy: 'user', convertToSalon: true }), chat.id, chat, context(),
  );

  it.each(ways)('has the whole autonomous block of its row cleared by %s', async (_what, prepare) => {
    const at = '2026-01-01T00:00:00.000Z';
    const block = {
      chatType: 'autonomous', budgetMaxTurns: 9, budgetMaxTokens: 900, budgetMaxWallClockMs: 9_000, budgetEstimatedSpendCapUSD: 0.5,
      scheduleCron: '0 9 * * *', scheduleFreshnessWindowMs: 60_000, scheduleNextRunAt: at, scheduleLastRunAt: at,
      runState: 'paused', currentRunId: crypto.randomUUID(), runStateMessage: 'Resting.', runStartedAt: at, runEndedAt: at, runPausedAt: at,
      runPausedAccumMs: 5, runTurnsConsumed: 4, runTokensConsumed: 400, runSpendUSD: 0.25,
      runMilestonesAnnounced: 2, runDestructiveToolsAllowed: 1, budgetExcludeCacheHits: 0, runVisibility: 'open',
    };
    const columns = Object.keys(block).map((name) => `"${name}"`).join(', ');
    const rowOf = (id: string) => db().prepare(`SELECT ${columns} FROM chats WHERE id = ?`).get(id);
    const chatId = await room(hesper, tobiah, wick);
    await chats().update(chatId, block as never);
    expect(rowOf(chatId)).toEqual(block);
    expect((await (await prepare(chatId))()).ok).toBe(true);
    expect(rowOf(chatId)).toEqual({
      chatType: 'salon', budgetMaxTurns: null, budgetMaxTokens: null, budgetMaxWallClockMs: null, budgetEstimatedSpendCapUSD: null,
      scheduleCron: null, scheduleFreshnessWindowMs: null, scheduleNextRunAt: null, scheduleLastRunAt: null,
      runState: null, currentRunId: null, runStateMessage: null, runStartedAt: null, runEndedAt: null, runPausedAt: null,
      runPausedAccumMs: null, runTurnsConsumed: null, runTokensConsumed: null, runSpendUSD: null,
      runMilestonesAnnounced: 0, runDestructiveToolsAllowed: 0, budgetExcludeCacheHits: 1, runVisibility: null,
    });
    expect(await told(chatId)).toBe(1);
  });

  it.each(ways)('is told once that it was converted when a second window asks for %s', async (_what, prepare) => {
    const chatId = await autonomous(hesper, tobiah, wick);
    const second = await prepare(chatId);
    await handOver(chatId, (await seatOf(chatId, tobiah))!.id);
    expect(await told(chatId)).toBe(1);
    expect((await second()).ok).toBe(true);
    expect({ ...(await kindOf(chatId)), told: await told(chatId) }).toEqual({ chatType: 'salon', scheduleCron: null, told: 1 });
  });

  it.each([
    ['as it is removed', {}, { status: 'removed' }],
    ['as it steps away', {}, { status: 'absent' }],
    ['as it is made inactive', {}, { isActive: false }],
    ['that is removed', { status: 'removed', isActive: false }, {}],
    ['that is away', { status: 'absent', isActive: false }, {}],
  ])('is not converted by a seat handed over %s', async (_what, before, more) => {
    const chatId = await autonomous(hesper, tobiah, wick);
    const { id } = (await seatOf(chatId, hesper))!;
    if (Object.keys(before).length > 0) await chats().updateParticipant(chatId, id, before as never);
    const was = (await chatOf(chatId)).participants;
    expect(await answerOf(() => handOver(chatId, id, more))).toEqual({ status: 400, code: null });
    expect(await kindOf(chatId)).toEqual({ chatType: 'autonomous', scheduleCron: '0 9 * * *' });
    expect((await chatOf(chatId)).participants).toEqual(was);
    // Brought back in the same request, it is handed over.
    expect((await handOver(chatId, id, { status: 'active' })).status).toBe(200);
    expect({ ...(await kindOf(chatId)), told: await told(chatId) }).toEqual({ chatType: 'salon', scheduleCron: null, told: 1 });
  });

  it('is converted with the seat that is handed over, or neither is saved, when the chat cannot be read', async () => {
    const answers: object[] = [];
    let chatId = '';
    let answer = DONE;
    await eachRead(CHAT_READS, async () => {
      chatId = await autonomous(hesper, tobiah);
      const { id } = (await seatOf(chatId, hesper))!;
      return async () => { answer = (await answerOf(() => handOver(chatId, id))) as typeof DONE; };
    }, async () => {
      answers.push(answer);
      const taken = (await seatOf(chatId, hesper))!.controlledBy === 'user';
      expect(await kindOf(chatId)).toEqual(taken ? { chatType: 'salon', scheduleCron: null } : { chatType: 'autonomous', scheduleCron: '0 9 * * *' });
      // The line has a read of its own, which may be the one that fails.
      expect(await told(chatId)).toBeLessThanOrEqual(taken ? 1 : 0);
      // Once the seat is saved, a failure is of what came after it.
      if (!taken) expect(answer).toEqual(UNREAD);
    });
    expect(answers.slice(0, 3)).toEqual([UNREAD, UNREAD, UNREAD]);
    expect(answers.at(-1)).toEqual(DONE);
  }, 240_000);

  it('is settled and told so when a later write of the same request fails', async () => {
    const chatId = await autonomous(hesper, tobiah);
    const jobId = await enqueueAutonomousRoomTurn({ chatId, runId: crypto.randomUUID() } as never);
    const { id } = (await seatOf(chatId, hesper))!;
    const { error } = await whileRefused('BEFORE UPDATE OF impersonatingParticipantIds ON chats', () => handOver(chatId, id));
    expect(error).toBeDefined();
    expect({ ...(await kindOf(chatId)), told: await told(chatId), job: (await repos().backgroundJobs.findById(jobId))?.status ?? 'gone' })
      .toEqual({ chatType: 'salon', scheduleCron: null, told: 1, job: 'DEAD' });
    expect((await handOver(chatId, id)).status).toBe(200);
    const { impersonatingParticipantIds } = await chatOf(chatId);
    expect({ impersonatingParticipantIds, told: await told(chatId) }).toEqual({ impersonatingParticipantIds: [id], told: 1 });
  });
});

it('a character that could not be deleted keeps its disguise rows', async () => {
  const wren = (await repos().characters.create({ name: 'Wren', description: 'Of the company.' } as never)).id;
  const chatId = await room(wren, tobiah, olive);
  await wear(chatId, wren);
  await whileRefused(`BEFORE DELETE ON characters WHEN OLD.id = '${wren}'`, () => executeCascadeDelete(wren, { deleteExclusiveChats: false, deleteExclusiveImages: false }));
  expect(await repos().characters.findById(wren)).not.toBeNull();
  expect(await wornBy(chatId, wren)).toBe('Count Orlov');
  await executeCascadeDelete(wren, { deleteExclusiveChats: false, deleteExclusiveImages: false });
  expect((await loadDisguiseLedger(chatId)).rows).toHaveLength(0);
});

it('a merge lists everybody it leaves out, with a reason', async () => {
  const gone = (await repos().characters.create({ name: 'Gone', description: 'Of the company.' } as never)).id;
  const asleep = (await repos().characters.create({ name: 'Asleep', description: 'Of the company.' } as never)).id;
  const source = await room(gone, asleep, tobiah, olive);
  const target = await room(hesper, pell);
  const findById = repos().characters.findById.bind(repos().characters);
  const spy = jest.spyOn(repos().characters, 'findById').mockImplementation((async (id: string) => {
    if (id === gone) return null;
    const found = await findById(id);
    return id === asleep ? { ...found, archivedAt: new Date().toISOString() } : found;
  }) as never);
  const merge = () => applyChatMerge({ targetChatId: target, sourceChatId: source, userId: SINGLE_USER_ID, includeCharacterIds: [gone, asleep, tobiah], repos: repos() });
  const result = await merge();
  expect(result.mergedCharacterIds).toEqual([tobiah]);
  expect(result.notSeated).toEqual([
    { characterId: gone, reason: 'Character not found' },
    { characterId: asleep, reason: expect.stringContaining('Asleep is archived') },
  ]);
  spy.mockRestore();
  const add = jest.spyOn(chats(), 'addParticipant').mockResolvedValue(null);
  await expect(applyChatMerge({ targetChatId: target, sourceChatId: source, userId: SINGLE_USER_ID, includeCharacterIds: [asleep], repos: repos() })).rejects.toThrow('Chat not found');
  add.mockRestore();
});

describe('a character seated twice in an old chat', () => {
  const twice = async () => {
    const chatId = await room(hesper, hesper, olive);
    const [gone, live] = (await chatOf(chatId)).participants;
    const on = (participantId: string) => putOnDisguise({ chatId, participantId, disguise, announce: 'none', dress: false } as never);
    const leave = () => chats().updateParticipant(chatId, gone.id, { status: 'removed', isActive: false, removedAt: new Date().toISOString() } as never);
    return { chatId, gone: gone.id, live: live.id, on, leave };
  };

  it('is carried over and merged as the seat that is there', async () => {
    const { chatId, gone, on, leave } = await twice();
    await on(gone);
    await leave();
    const next = await cast([hesper, olive], { continuationFromChatId: chatId });
    expect(next.ok && (await wornBy(next.chat.id, hesper))).toBe('nothing');
    const target = await room(tobiah, pell);
    await applyChatMerge({ targetChatId: target, sourceChatId: chatId, userId: SINGLE_USER_ID, includeCharacterIds: [hesper], repos: repos() });
    expect(await wornBy(target, hesper)).toBe('nothing');
  });

  it('and in its disguise when that seat wears one', async () => {
    const { chatId, live, on, leave } = await twice();
    await on(live);
    await leave();
    const next = await cast([hesper, olive], { continuationFromChatId: chatId });
    expect(next.ok && (await wornBy(next.chat.id, hesper))).toBe('Count Orlov');
  });
});
