/**
 * Arrivals in a disguise and the stored prompts of a chat, while a read fails as
 * a disk error does or a trigger refuses a write: the seat and its disguise are
 * saved together, or neither is, and asking again works. A real instance.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// An ES module the opening's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { loadUserBinding } from '@/lib/characters/outward';
import { applyChatMerge } from '@/lib/chat/apply-chat-merge';
import { buildTurnSystemPrompt } from '@/lib/chat/context/turn-system-prompt';
import { castChat } from '@/lib/chat/opening/cast';
import { createChatSchema } from '@/lib/chat/opening/schema';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { putOnDisguise } from '@/lib/disguises/wear';
import { getRepositories } from '@/lib/repositories/factory';
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler';
import { handleMergeConversation } from '@/server/routes/v1/chats/[id]/actions/merge';
import {
  handleAddParticipantAction,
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
let missing: { mountPointId: string; path: string };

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
const welcomes = async (chatId: string) =>
  (await chats().getMessages(chatId)).filter((row) => row.type === 'message' && row.systemKind === 'add').length;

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
const PROMPT_WRITES = 'BEFORE UPDATE OF compiledIdentityStacks ON chats';
const newChats = async (known: Set<string>) => (await chats().findAll()).filter((c) => !known.has(c.id));
const allChats = async () => new Set((await chats().findAll()).map((c) => c.id));

/** Run `act` once for each read that matches, with that one failing; the last run has none. */
async function eachRead(
  matches: RegExp,
  act: () => Promise<() => Promise<unknown>>,
  check: (error: Error | undefined) => Promise<void>,
  on: () => ReturnType<typeof db> = db,
) {
  for (let nth = 1; ; nth++) {
    const work = await act();
    const { hits, error } = await whileReadsFail(on(), (sql) => matches.test(sql), work, nth);
    await check(error);
    if (hits < nth) return nth - 1;
  }
}

beforeAll(async () => {
  instance = await startRealInstance('dressed-before-seated', { template: true });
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
  missing = { mountPointId: shelf.mountPointId, path: 'Disguises/Nobody At All.md' };
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe("the stored prompts are built again for the player's seat", () => {
  const compiled = async (...cast: string[]) => {
    const chatId = await room(...cast);
    await compileAllIdentityStacks(await chatOf(chatId));
    expect(await stored(chatId)).toContain('friend of Olive');
    return chatId;
  };

  it('after a return', async () => {
    const chatId = await compiled(hesper, tobiah, olive);
    await remove(chatId, olive);
    expect((await add(chatId, olive, { disguiseSelection: chosen(olive) })).status).toBe(200);
    expect(await wornBy(chatId, olive)).toBe('Count Orlov');
    expect(await stored(chatId)).toContain('friend of Count Orlov');
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Count Orlov');
  });

  it('when it leaves and another is there', async () => {
    const chatId = await compiled(hesper, tobiah, olive, pell);
    await remove(chatId, olive);
    expect(await stored(chatId)).toContain('friend of Pell');
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Pell');
  });

  it('when it steps away and another is there', async () => {
    const chatId = await compiled(hesper, tobiah, olive, pell);
    const { id } = (await seatOf(chatId, olive))!;
    await handleUpdateParticipantAction(ask({ participantId: id, status: 'absent' }), chatId, context());
    expect(await stored(chatId)).toContain('friend of Pell');
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Pell');
  });

  it('when the prompts cannot be written at a change of face', async () => {
    const chatId = await compiled(tobiah, olive);
    await whileRefused(PROMPT_WRITES, () => wear(chatId, olive));
    expect(await wornBy(chatId, olive)).toBe('nothing');
    await wear(chatId, olive);
    expect(await wornBy(chatId, olive)).toBe('Count Orlov');
    expect(await stored(chatId)).toContain('friend of Count Orlov');
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Count Orlov');
  });

  it('when only the new prompts cannot be written at a change of face', async () => {
    const chatId = await compiled(tobiah, olive);
    await whileRefused(`${PROMPT_WRITES} WHEN NEW.compiledIdentityStacks IS NOT NULL`, () => wear(chatId, olive));
    expect(await wornBy(chatId, olive)).toBe('Count Orlov');
    expect(await stored(chatId)).toBe('"none"');
    expect(await nextPrompt(chatId, tobiah)).toContain('friend of Count Orlov');
  });

  it('when the prompts cannot be written as it is handed to a model', async () => {
    const chatId = await compiled(tobiah, olive, pell);
    const { id } = (await seatOf(chatId, olive))!;
    const hand = () => handleUpdateParticipantAction(ask({ participantId: id, controlledBy: 'llm', connectionProfileId: profileId }), chatId, context());
    await whileRefused(PROMPT_WRITES, hand);
    expect((await seatOf(chatId, olive))!.controlledBy).toBe('user');
    await hand();
    expect((await seatOf(chatId, olive))!.controlledBy).toBe('llm');
    expect(await stored(chatId)).toContain('friend of Pell');
  });
});

it.each([
  ['a change of face', (chatId: string) => wear(chatId, olive), 'friend of Count Orlov'],
  ['a seat that left', (chatId: string) => remove(chatId, olive), 'friend of Pell'],
] as const)('a prompt that was being compiled during %s is compiled again', async (_what, change, expected) => {
  const chatId = await room(tobiah, hesper, olive, pell);
  // Tobiah's is compiled, and the compile waits over the next seat.
  const findById = repos().characters.findById.bind(repos().characters);
  let held = false;
  let goOn!: () => void;
  const waiting = new Promise<void>((resolve) => { goOn = resolve; });
  const spy = jest.spyOn(repos().characters, 'findById').mockImplementation((async (id: string) => {
    const character = await findById(id);
    if (!held && id === hesper) { held = true; await waiting; }
    return character;
  }) as never);
  const compiling = compileAllIdentityStacks(await chatOf(chatId));
  while (!held) await new Promise((resolve) => setImmediate(resolve));
  await change(chatId);
  goOn();
  await compiling;
  spy.mockRestore();
  expect(await stored(chatId)).toContain(expected);
  expect(await nextPrompt(chatId, tobiah)).toContain(expected);
});

it('a stored prompt and the scene change together, or neither does', async () => {
  const chatId = await room(tobiah, olive);
  await handleSetScenario(ask({ scenario: 'A lamp-lit cellar.' }), chatId, context());
  expect(await stored(chatId)).toContain('lamp-lit cellar');
  const toThePier = () => handleSetScenario(ask({ scenario: 'A windy pier.' }), chatId, context());
  await whileRefused(PROMPT_WRITES, toThePier);
  expect((await chatOf(chatId)).scenarioText).toBe('A lamp-lit cellar.');
  expect(await stored(chatId)).toContain('lamp-lit cellar');
  await toThePier();
  expect(await stored(chatId)).toContain('windy pier');
});

describe('a chat that cannot be read', () => {
  const CHAT_READS = /FROM "chats"/;

  it.each([['new', false], ['returning', true]])('leaves a %s seat in its chosen disguise, or not there', async (_what, returning) => {
    let chatId = '';
    const reads = await eachRead(CHAT_READS, async () => {
      chatId = await room(...(returning ? [hesper] : []), tobiah, olive);
      if (returning) await chats().updateParticipant(chatId, (await seatOf(chatId, hesper))!.id, { status: 'removed', isActive: false } as never);
      const chat = await chatOf(chatId);
      return () => handleAddParticipantAction(
        ask({ type: 'CHARACTER', characterId: hesper, connectionProfileId: profileId, disguiseSelection: chosen(hesper) }), chatId, chat, context(),
      );
    }, async (error) => {
      const worn = await wornBy(chatId, hesper);
      expect(['Count Orlov', 'not seated']).toContain(worn);
      // Refused, or seated: a seat that is there was not reported as failed, and nobody is welcomed twice or unseated.
      expect(!!error).toBe(worn === 'not seated');
      expect(await welcomes(chatId)).toBeLessThanOrEqual(worn === 'not seated' ? 0 : 1);
      // The next request works.
      if (error) {
        await add(chatId, hesper, { disguiseSelection: chosen(hesper) });
        expect(await wornBy(chatId, hesper)).toBe('Count Orlov');
        expect((await chatOf(chatId)).participants.filter((p) => p.characterId === hesper)).toHaveLength(1);
      }
    });
    expect(reads).toBeGreaterThan(0);
  }, 240_000);

  it('leaves a merged seat in the disguise it wore, or not there', async () => {
    let source = '';
    let target = '';
    await eachRead(CHAT_READS, async () => {
      source = await room(hesper, olive);
      await wear(source, hesper);
      target = await room(tobiah, olive);
      return () => applyChatMerge({ targetChatId: target, sourceChatId: source, userId: SINGLE_USER_ID, repos: repos() });
    }, async () => {
      expect(['Count Orlov', 'not seated']).toContain(await wornBy(target, hesper));
    });
  }, 240_000);
});

it.each([
  ['the main database', () => db(), /^\s*SELECT/i],
  ['the store index', () => getRawMountIndexDatabase()!, /^\s*SELECT/i],
] as const)('with any one read of %s failing, a joining seat is saved in its disguise or not at all', async (_what, on, matches) => {
  let chatId = '';
  await eachRead(matches, async () => {
    chatId = await room(tobiah, olive);
    const chat = await chatOf(chatId);
    return () => handleAddParticipantAction(
      ask({ type: 'CHARACTER', characterId: hesper, connectionProfileId: profileId, disguiseSelection: chosen(hesper) }), chatId, chat, context(),
    );
  }, async () => {
    expect(['Count Orlov', 'not seated']).toContain(await wornBy(chatId, hesper));
  }, on);
}, 600_000);

describe('a disguise that cannot be worn', () => {
  it.each([
    ['whose file is not there', () => missing, null],
    ['that cannot be recorded', () => disguise, LEDGER_WRITES],
  ] as const)('%s: no new seat, no returning one, no merged one and no chat', async (_what, ref, refused) => {
    const attempt = <T>(work: () => Promise<T>) => (refused ? whileRefused(refused, work) : work().then((result) => ({ result, error: undefined }), (error: Error) => ({ error, result: undefined })));

    const joined = await room(tobiah, olive);
    const join = await attempt(() => add(joined, hesper, { disguiseSelection: chosen(hesper, ref()) }));
    expect({ join: await wornBy(joined, hesper), welcomes: await welcomes(joined), said: !!join.error }).toEqual({ join: 'not seated', welcomes: 0, said: true });
    expect(join.error!.message).not.toMatch(/refused by the test|SQLITE|chat_disguise/i);

    const left = await room(hesper, tobiah, olive);
    await remove(left, hesper);
    const before = await welcomes(left);
    await attempt(() => add(left, hesper, { disguiseSelection: chosen(hesper, ref()) }));
    expect({ back: await wornBy(left, hesper), welcomes: await welcomes(left) }).toEqual({ back: 'not seated', welcomes: before });

    const source = await room(hesper, olive);
    const target = await room(tobiah, olive);
    const merge = await attempt(async () => handleMergeConversation(
      ask({ sourceChatId: source, disguiseSelections: [chosen(hesper, ref())] }), target, await chatOf(target), context(),
    ));
    expect({ merged: await wornBy(target, hesper), said: !!merge.error }).toEqual({ merged: 'not seated', said: true });

    const known = await allChats();
    const made = await attempt(() => cast([hesper, olive], { disguiseSelections: [chosen(hesper, ref())] }));
    expect({ chats: (await newChats(known)).length, said: !!made.error }).toEqual({ chats: 0, said: true });

    // The next request, with what it asks for in place, works.
    await add(joined, hesper, { disguiseSelection: chosen(hesper) });
    expect(await wornBy(joined, hesper)).toBe('Count Orlov');
    const again = await cast([hesper, olive], { disguiseSelections: [chosen(hesper)] });
    expect(again.ok && (await wornBy(again.chat.id, hesper))).toBe('Count Orlov');
  }, 240_000);

  it('because the room has it on already: the seat is not saved, and comes in without one when asked', async () => {
    const chatId = await room(tobiah, olive);
    await wear(chatId, tobiah);
    await expect(add(chatId, hesper, { disguiseSelection: chosen(hesper) })).rejects.toThrow('already wearing Count Orlov');
    expect(await wornBy(chatId, hesper)).toBe('not seated');
    await add(chatId, hesper);
    expect(await wornBy(chatId, hesper)).toBe('nothing');
  });
});

it('a merge names whoever could not be seated in their disguise, and brings in the rest', async () => {
  const source = await room(hesper, tobiah, olive);
  await wear(source, hesper);
  const target = await room(wick, pell);
  await wear(target, wick);
  const merge = async (more: object = {}) =>
    (await handleMergeConversation(ask({ sourceChatId: source, characterIds: [hesper, tobiah], ...more }), target, await chatOf(target), context())).json();
  expect((await merge()).merge).toMatchObject({
    mergedCharacterIds: [tobiah],
    notSeated: [{ characterId: hesper, reason: expect.stringContaining('already wearing Count Orlov') }],
  });
  expect(await wornBy(target, hesper)).toBe('not seated');
  // Asked again for her as herself, she comes in.
  expect((await merge({ disguiseSelections: [{ characterId: hesper, mode: 'none' }] })).merge).toMatchObject({ mergedCharacterIds: [hesper], notSeated: [] });
}, 60_000);

describe('a continuation', () => {
  it('whose carried disguises cannot be written makes no chat, and works when asked again', async () => {
    const source = await room(hesper, olive);
    await wear(source, hesper);
    const known = await allChats();
    const { error } = await whileRefused(LEDGER_WRITES, () => cast([hesper, olive], { continuationFromChatId: source }));
    expect({ chats: (await newChats(known)).length, said: !!error }).toEqual({ chats: 0, said: true });
    const again = await cast([hesper, olive], { continuationFromChatId: source });
    expect(again.ok && { worn: await wornBy(again.chat.id, hesper), title: again.chat.title }).toEqual({ worn: 'Count Orlov', title: 'Chat with Count Orlov' });
  });

  it('of a chat that seats a character twice carries the disguise of the one that wears it', async () => {
    const source = await room(hesper, hesper, olive);
    const [wearer, other] = (await chatOf(source)).participants;
    await putOnDisguise({ chatId: source, participantId: wearer.id, disguise, announce: 'none', dress: false } as never);
    // Each seat's entries count from 0, so the two have an entry of one number.
    const [on] = (await loadDisguiseLedger(source)).rows;
    await repos().disguiseTimeline.record({ ...on, id: undefined, participantId: other.id, kind: 'off', snapshot: null, disguiseId: null } as never);
    const again = await cast([hesper, olive], { continuationFromChatId: source });
    expect(again.ok && (await wornBy(again.chat.id, hesper))).toBe('Count Orlov');
    expect(again.ok && (await loadDisguiseLedger(again.chat.id)).rows).toHaveLength(2);
  });
});

it("a chat cast in a disguise is named by it from the start, when its name could not be changed afterwards", async () => {
  const known = await allChats();
  await whileRefused('BEFORE UPDATE OF title ON chats', () => cast([hesper, olive], { disguiseSelections: [chosen(hesper)] }));
  expect((await newChats(known)).map((c) => c.title)).toEqual(['Chat with Count Orlov']);
});
