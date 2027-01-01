/**
 * A seat that comes into a chat, or changes its face, while the disguise ledger
 * cannot be read (refactor 5.1, S1.P8, L004). Each read of the ledger fails in
 * turn, with the driver's own error. Whichever it is, the seat is either not
 * there or it is in disguise, and no row the room reads has the wearer's name.
 * A real instance.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// An ES module the opening's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { applyChatMerge } from '@/lib/chat/apply-chat-merge';
import { runOpening } from '@/lib/chat/opening/run';
import { castChat } from '@/lib/chat/opening/cast';
import { createChatSchema } from '@/lib/chat/opening/schema';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { createDisguise } from '@/lib/disguises/item-mutations';
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader';
import { resolveDisguiseLocation } from '@/lib/disguises/location';
import { putOnDisguise } from '@/lib/disguises/wear';
import { getRepositories } from '@/lib/repositories/factory';
import { recompileCharacterSeats } from '@/lib/services/system-prompt-compiler/character-fanout';
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler';
import { handleMergeConversation } from '@/server/routes/v1/chats/[id]/actions/merge';
import { handleAddParticipantAction, handleUpdateParticipantAction } from '@/server/routes/v1/chats/[id]/actions/participants';
import { handleSetScenario } from '@/server/routes/v1/chats/[id]/actions/scenario';

let instance: RealInstance | undefined;
let profileId: string;
let hesper: string;
let tobiah: string;
let olive: string;
let pell: string;
let disguise: { mountPointId: string; path: string };

const repos = () => getRepositories();
const chats = () => repos().chats;
const db = () => getRawDatabase()!;
const seat = (characterId: string, controlledBy: 'llm' | 'user', displayOrder: number) => {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy, connectionProfileId: controlledBy === 'llm' ? profileId : null, status: 'active', isActive: true, displayOrder, hasHistoryAccess: true, createdAt: now, updatedAt: now };
};

/** A chat between these characters, the last of them the person's. */
const room = async (...cast: string[]) => (await chats().create({
  title: 'The Long Lamp', participants: cast.map((id, n) => seat(id, [olive, pell].includes(id) ? 'user' : 'llm', n)),
} as never)).id;
const seatOf = async (chatId: string, characterId: string) =>
  (await chats().findById(chatId))!.participants.find((p) => p.characterId === characterId && p.status !== 'removed');
const wear = async (chatId: string, characterId: string) =>
  putOnDisguise({ chatId, participantId: (await seatOf(chatId, characterId))!.id, disguise, announce: 'none', dress: false } as never);
const wornBy = async (chatId: string, characterId: string) => {
  const seated = await seatOf(chatId, characterId);
  return seated ? (await loadDisguiseLedger(chatId)).currentWearing(seated.id)?.snapshot.name ?? 'nothing' : 'not seated';
};
const kinds = async (chatId: string) => (await chats().getMessages(chatId)).flatMap((row) => (row.type === 'message' && row.systemKind) || []);
const ask = (body: object) => ({ json: async () => body }) as never;
const context = () => ({ user: { id: SINGLE_USER_ID }, repos: repos() }) as never;
/** What every seat may read. */
const publicText = async (chatId: string) => JSON.stringify((await chats().getMessages(chatId)).filter((row) => row.type === 'message' && !row.targetParticipantIds?.length));

/** Run `act` once for each read of the ledger it makes, with that one failing. */
async function eachLedgerRead(
  act: (nth: number) => Promise<() => Promise<unknown>>,
  check: (error: Error | undefined, nth: number, result: unknown) => Promise<void>,
  /** Only the reads of this chat's ledger. */
  ofChat?: () => string,
) {
  let nth = 0;
  for (;;) {
    nth++;
    const work = await act(nth);
    const { hits, error, result } = await whileReadsFail(
      db(),
      (sql, args) => /SELECT \* FROM "chat_disguise_timeline" WHERE "chatId"/.test(sql) && (!ofChat || JSON.stringify(args).includes(ofChat())),
      work,
      nth,
    );
    await check(error, nth, result);
    if (hits < nth) break;
  }
  // The last run is the one in which nothing failed.
  return nth - 1;
}

beforeAll(async () => {
  instance = await startRealInstance('ledger-unreadable-while-seating', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  profileId = (await repos().connections.create({ name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {} } as never)).id;
  const make = async (name: string, more: object = {}) => (await repos().characters.create({ name, description: 'Of the company.', ...more } as never)).id;
  hesper = await make('Hesper');
  tobiah = await make('Tobiah', { personality: 'An old friend of {{user}}. The scene: {{scenario}}' });
  olive = await make('Olive');
  pell = await make('Pell');
  const shelf = (await resolveDisguiseLocation('general', null as never, repos(), { ensure: true }))!;
  await createDisguise(shelf, { name: 'Count Orlov' } as never);
  disguise = { mountPointId: shelf.mountPointId, path: 'Disguises/Count Orlov.md' };
}, 240_000);
afterAll(async () => { await instance?.stop(); });

describe('casting', () => {
  const cast = (more: object) => castChat(createChatSchema.parse({
    participants: [{ type: 'CHARACTER', characterId: hesper, controlledBy: 'llm', connectionProfileId: profileId }, { type: 'CHARACTER', characterId: olive, controlledBy: 'user' }],
    ...more,
  }), { userId: SINGLE_USER_ID, repos: repos() });

  it.each([['chosen', true], ['carried by a continuation', false]])('a disguise %s is on, or there is no chat', async (_what, chosen) => {
    const known = new Set((await chats().findAll()).map((c) => c.id));
    await eachLedgerRead(async () => {
      if (chosen) return () => cast({ disguiseSelections: [{ characterId: hesper, mode: 'chosen', disguise }] });
      const source = await room(hesper, olive);
      await wear(source, hesper);
      known.add(source);
      return () => cast({ continuationFromChatId: source });
    }, async (error) => {
      const made = (await chats().findAll()).filter((c) => !known.has(c.id));
      expect(made).toHaveLength(error ? 0 : 1);
      for (const chat of made) {
        known.add(chat.id);
        expect({ worn: await wornBy(chat.id, hesper), title: chat.title }).toEqual({ worn: 'Count Orlov', title: 'Chat with Count Orlov' });
      }
    });
  }, 240_000);
});

describe('joining', () => {
  const add = async (chatId: string, body: object) => handleAddParticipantAction(
    { json: async () => ({ type: 'CHARACTER', characterId: hesper, connectionProfileId: profileId, joinScenario: 'In from the rain.', ...body }) } as never,
    chatId, (await chats().findById(chatId))!, { user: { id: SINGLE_USER_ID }, repos: repos() } as never,
  );

  it('a new seat with a chosen disguise is in it, or is not there', async () => {
    let chatId = '';
    const reads = await eachLedgerRead(async () => {
      chatId = await room(tobiah, olive);
      return () => add(chatId, { disguiseSelection: { characterId: hesper, mode: 'chosen', disguise } });
    }, async (error) => {
      expect(await wornBy(chatId, hesper)).not.toBe('nothing');
      if (!error) expect(await wornBy(chatId, hesper)).toBe('Count Orlov');
      expect(await publicText(chatId)).not.toContain('Hesper');
    });
    expect(reads).toBeGreaterThan(0);
  }, 240_000);

  it('a seat that left in disguise comes back in it, and is welcomed under no other name', async () => {
    let chatId = '';
    await eachLedgerRead(async () => {
      chatId = await room(hesper, tobiah, olive);
      await wear(chatId, hesper);
      const { id } = (await seatOf(chatId, hesper))!;
      await chats().updateParticipant(chatId, id, { status: 'removed', isActive: false } as never);
      return () => add(chatId, {});
    }, async () => {
      expect(['Count Orlov', 'not seated']).toContain(await wornBy(chatId, hesper));
      expect(await publicText(chatId)).not.toContain('Hesper');
    });
  }, 240_000);

  it('a merged seat wears what it wore, or is not merged', async () => {
    let source = '';
    let target = '';
    await eachLedgerRead(async () => {
      source = await room(hesper, olive);
      await wear(source, hesper);
      target = await room(tobiah, olive);
      return () => applyChatMerge({ targetChatId: target, sourceChatId: source, userId: SINGLE_USER_ID, repos: repos() });
    }, async (error) => {
      expect(await wornBy(target, hesper)).toBe(error ? 'not seated' : 'Count Orlov');
      expect(await publicText(target)).not.toContain('Hesper');
    });
  }, 240_000);
});

it.each([
  ['a new seat', false],
  ['a seat that comes back', true],
])('%s is told its note once, or is not there to be told', async (_what, returning) => {
  let chatId = '';
  await eachLedgerRead(async () => {
    chatId = await room(...(returning ? [hesper] : []), tobiah, olive);
    if (returning) await chats().updateParticipant(chatId, (await seatOf(chatId, hesper))!.id, { status: 'removed', isActive: false } as never);
    return async () => handleAddParticipantAction(
      ask({ type: 'CHARACTER', characterId: hesper, connectionProfileId: profileId, joinScenario: 'In from the rain.' }), chatId, (await chats().findById(chatId))!, context(),
    );
  }, async (error) => {
    const seated = !!(await seatOf(chatId, hesper));
    // Asking again works for a seat that is not there, and one that is needs no second try.
    expect({ failed: !!error, notes: (await kinds(chatId)).filter((kind) => kind === 'join-scenario').length }).toEqual({ failed: !seated, notes: seated ? 1 : 0 });
  });
}, 240_000);

it('a merge that could not read the ledger says so, to be tried again', async () => {
  let source = '';
  const statuses: number[] = [];
  await eachLedgerRead(async () => {
    source = await room(hesper, olive);
    const target = await room(tobiah, olive);
    return async () => handleMergeConversation(ask({ sourceChatId: source }), target, (await chats().findById(target))!, context());
  }, async (error, _nth, result) => {
    // The middleware answers a read failure that a handler lets go: a 503 READ_FAILED.
    statuses.push(error ? Number((error as { code?: string }).code === 'READ_FAILED' && 503) : (result as Response).status);
  });
  expect(new Set(statuses)).toEqual(new Set([503, 200]));
}, 240_000);

it('those who stayed behind are named once, whatever can be read of the old chat by then', async () => {
  let source = '';
  const known = new Set<string>();
  await eachLedgerRead(async () => {
    source = await room(hesper, tobiah, olive);
    for (const chat of await chats().findAll()) known.add(chat.id);
    return () => castChat(createChatSchema.parse({
      continuationFromChatId: source,
      participants: [{ type: 'CHARACTER', characterId: hesper, controlledBy: 'llm', connectionProfileId: profileId }, { type: 'CHARACTER', characterId: olive, controlledBy: 'user' }],
    }), { userId: SINGLE_USER_ID, repos: repos() });
  }, async () => {
    for (const chat of (await chats().findAll()).filter((c) => !known.has(c.id))) {
      known.add(chat.id);
      expect((await kinds(chat.id)).filter((kind) => kind === 'off-scene-left-behind')).toHaveLength(1);
    }
  }, () => source);
}, 240_000);

it('an autonomous room is not converted for a change that then fails', async () => {
  let chatId = '';
  await eachLedgerRead(async () => {
    chatId = await room(hesper, tobiah);
    await chats().update(chatId, { chatType: 'autonomous' } as never);
    const { id } = (await seatOf(chatId, hesper))!;
    return () => handleUpdateParticipantAction(ask({ participantId: id, controlledBy: 'user', status: 'silent', convertToSalon: true }), chatId, context());
  }, async (error) => {
    expect((await chats().findById(chatId))!.chatType === 'autonomous').toBe(!!error);
  });
}, 240_000);

it('a character edited in a chat she is seated in twice keeps no old prompt on either seat', async () => {
  const wick = (await repos().characters.create({ name: 'Wick', description: 'Of the company.', personality: 'Old and slow.' } as never)).id;
  let chatId = '';
  const kept: string[][] = [];
  await eachLedgerRead(async () => {
    await repos().characters.update(wick, { personality: 'Old and slow.' } as never);
    chatId = await room(wick, wick, olive);
    await compileAllIdentityStacks((await chats().findById(chatId))!);
    await repos().characters.update(wick, { personality: 'Young and quick.' } as never);
    return () => recompileCharacterSeats(wick, { reason: 'test' });
  }, async () => {
    const { participants, compiledIdentityStacks } = (await chats().findById(chatId))!;
    const { stacks } = (compiledIdentityStacks ?? { stacks: {} }) as unknown as { stacks: Record<string, string> };
    kept.push(participants.slice(0, 2).map(({ id }) => (!stacks[id] ? 'none' : stacks[id].includes('Young and quick') ? 'new' : 'old')));
  }, () => chatId);
  expect(kept).toEqual([['none', 'new'], ['new', 'none'], ['new', 'new']]);
}, 240_000);

describe('the stored prompts', () => {
  const stacks = async (chatId: string) => JSON.stringify((await chats().findById(chatId))!.compiledIdentityStacks ?? 'none');

  it('do not keep the old scene when the new one could not be compiled', async () => {
    let chatId = '';
    await eachLedgerRead(async () => {
      chatId = await room(tobiah, olive);
      await handleSetScenario(ask({ scenario: 'A lamp-lit cellar.' }), chatId, context());
      expect(await stacks(chatId)).toContain('lamp-lit cellar');
      return () => handleSetScenario(ask({ scenario: 'A windy pier.' }), chatId, context());
    }, async () => {
      expect((await chats().findById(chatId))!.scenarioText).toBe('A windy pier.');
      expect(await stacks(chatId)).not.toContain('lamp-lit cellar');
    });
  }, 240_000);

  it('do not name the player whose seat was handed to a model', async () => {
    let chatId = '';
    await eachLedgerRead(async () => {
      chatId = await room(tobiah, olive, pell);
      await compileAllIdentityStacks((await chats().findById(chatId))!);
      expect(await stacks(chatId)).toContain('friend of Olive');
      const { id } = (await seatOf(chatId, olive))!;
      return () => handleUpdateParticipantAction(ask({ participantId: id, controlledBy: 'llm', connectionProfileId: profileId }), chatId, context());
    }, async (error) => {
      if (error) return;
      expect((await seatOf(chatId, olive))!.controlledBy).toBe('llm');
      expect(await stacks(chatId)).not.toContain('friend of Olive');
    });
  }, 240_000);
});

it('an opening broken off by a failed read is finished by the next open, and says nothing twice', async () => {
  let chatId = '';
  const reads = await eachLedgerRead(async () => {
    const cast = await castChat(createChatSchema.parse({
      scenario: 'A lamp-lit cellar.',
      outfitSelections: [{ characterId: hesper, mode: 'none' }],
      participants: [
        ...[hesper, tobiah].map((characterId) => ({ type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId })),
        { type: 'CHARACTER', characterId: olive, controlledBy: 'user' },
      ],
    }), { userId: SINGLE_USER_ID, repos: repos() });
    if (!cast.ok) throw new Error(cast.refusal.message);
    chatId = cast.chat.id;
    return () => runOpening({ repos: repos(), chatId, userId: SINGLE_USER_ID, trigger: 'open' });
  }, async (error) => {
    expect((await chats().getOpeningState(chatId)).state).toBe(error ? 'pending' : 'done');
    await runOpening({ repos: repos(), chatId, userId: SINGLE_USER_ID, trigger: 'open' });
    const said = await kinds(chatId);
    expect({
      state: (await chats().getOpeningState(chatId)).state,
      scenes: said.filter((kind) => kind === 'scenario').length,
      welcomes: said.filter((kind) => kind === 'add').length,
      introductions: said.filter((kind) => kind === 'user-character').length,
      dressed: Object.keys((await chats().findById(chatId))!.equippedOutfit ?? {}).sort(),
    }).toEqual({ state: 'done', scenes: 1, welcomes: 2, introductions: 1, dressed: [hesper, tobiah, olive].sort() });
  });
  expect(reads).toBeGreaterThanOrEqual(4);
}, 240_000);

it("the operator's old face does not stay in a prompt that could not be compiled again", async () => {
  let chatId = '';
  await eachLedgerRead(async () => {
    chatId = await room(tobiah, olive);
    await compileAllIdentityStacks((await chats().findById(chatId))!);
    expect(JSON.stringify((await chats().findById(chatId))!.compiledIdentityStacks)).toContain('friend of Olive');
    return () => wear(chatId, olive);
  }, async () => {
    if ((await wornBy(chatId, olive)) !== 'Count Orlov') return;
    expect(JSON.stringify((await chats().findById(chatId))!.compiledIdentityStacks ?? 'dropped')).not.toContain('Olive');
  });
}, 240_000);
