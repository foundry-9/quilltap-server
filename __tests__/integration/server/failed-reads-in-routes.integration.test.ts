/**
 * What the routes make of a read that throws (refactor 5.1, S1.P18). Three
 * rules, on a real instance:
 *
 * - a list goes on without the name of one thing it cannot read;
 * - "could not be read" is never taken for "nobody" where something is decided;
 * - what an answer or a notice needs is read before the change, or its failure
 *   does not report a change that is saved as one that failed.
 *
 * A character or project whose store is broken throws already. A single-row
 * read that the database fails still answers empty (`readFailure` is
 * `'fallback'`); `asAfterTheFlip` runs a request as it will be once it throws.
 */

jest.unmock('@/lib/auth/session');
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));
// An ES module Jest cannot load; the chat's code reaches it through the theme tools.
jest.mock('fontkit', () => ({}));
// No model is asked anything.
jest.mock('@/lib/services/scenario-builder/scenario-builder.service', () => ({ runScenarioBuilder: jest.fn(async () => undefined) }));
jest.mock('@/lib/services/api-key.service', () => ({
  ...jest.requireActual('@/lib/services/api-key.service'),
  resolveConnectionProfileApiKey: jest.fn(async () => ({ ok: true, apiKey: 'none' })),
}));
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/memory-trigger.service'),
  triggerConversationRender: jest.fn(async () => undefined),
}));

// `jest.setup.ts` answers a made-up vault, which is no store of the instance.
jest.unmock('@/lib/file-storage/character-vault-bridge');
import '../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout';
import { withStrictRepositoryFailures as asAfterTheFlip } from '@/lib/database/repositories/strict-failures';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { runScenarioBuilder } from '@/lib/services/scenario-builder/scenario-builder.service';
import { handleGet as characterGet } from '@/server/routes/v1/characters/[id]/handlers/get';
import { handlePost as charactersPost } from '@/server/routes/v1/characters/handlers/post';
import { GET as roomsGet } from '@/server/routes/v1/system/autonomous-rooms/route';
import { GET as toolsGet } from '@/server/routes/v1/tools/route';
import { POST as builderPost } from '@/server/routes/v1/scenario-builder/route';
import { GET as customToolsGet } from '@/server/routes/v1/chats/[id]/custom-tools/route';
import { POST as messagePost } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route';
import { handleAccessibleStores } from '@/server/routes/v1/chats/[id]/actions/documents';
import { handleEquipSlot } from '@/server/routes/v1/chats/[id]/actions/outfit';
import { handleImpersonate, handleStopImpersonate, handleUpdateParticipantAction } from '@/server/routes/v1/chats/[id]/actions/participants';
import { handleGetPhotoAlbums } from '@/server/routes/v1/chats/[id]/actions/photo-albums';
import { handleSetScenario } from '@/server/routes/v1/chats/[id]/actions/scenario';
import { handlePut as chatPut } from '@/server/routes/v1/chats/[id]/handlers/put';

jest.setTimeout(60_000);

let instance: RealInstance;
let mend: (() => void) | undefined;
const repos = () => getRepositories();
const ctx = () => ({ user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: repos() }) as any;
const url = (path: string) => `http://localhost/api/v1/${path}`;
const get = (path: string) => new Request(url(path));
const post = (path: string, body: unknown) =>
  new Request(url(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const putChat = (chatId: string, body: unknown) =>
  chatPut(new Request(url(`chats/${chatId}`), { method: 'PUT', body: JSON.stringify(body) }), ctx(), chatId);
const paramsOf = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as any;

let sound: any;
let broken: any;
let brokenProject: any;

const seat = (characterId: string, more: object = {}) => ({
  id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0, isActive: true, status: 'active',
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...more,
});
const chatOf = (participants: object[], more: object = {}) =>
  repos().chats.create({ title: 'Kettle', contextSummary: null, tags: [], participants, ...more } as any);
const notices = async (chatId: string) =>
  (await repos().chats.getMessages(chatId)).filter((m: any) => m.type === 'message' && m.systemSender === 'host');

/** A chat paused on a Courier turn of `place`, and the two ways to settle it. */
async function parkedTurn(place: ReturnType<typeof seat>) {
  const chat = await chatOf([place], { isPaused: true });
  const id = crypto.randomUUID();
  await repos().chats.addMessage(chat.id, {
    type: 'message', id, role: 'ASSISTANT', content: '', participantId: place.id, attachments: [],
    pendingExternalPrompt: '# Continuing the conversation', createdAt: new Date().toISOString(),
  } as any);
  const settle = (action: 'resolve-external-turn' | 'cancel-external-turn') => messagePost(
    post(`chats/${chat.id}/messages/${id}?action=${action}`, { replyContent: 'She folds the note away.' }),
    paramsOf({ id: chat.id, messageId: id }),
  );
  return { chat, id, settle };
}

/** Damage a table for the rest of the test; `mend` puts it right. */
const damage = (table: string) => { mend ??= instance.breakTable(table); };

beforeAll(async () => {
  instance = await startRealInstance('failed-reads-in-routes', { template: true });
  sound = await repos().characters.create({ name: 'Sound', controlledBy: 'llm' } as any);
  broken = await repos().characters.create({ name: 'Broken', controlledBy: 'llm' } as any);
  await writeDatabaseDocument(broken.characterDocumentMountPointId!, 'properties.json', '{ "title": oops');
  brokenProject = await repos().projects.create({ name: 'Voyage', characterRoster: [], state: {} } as any);
  await writeDatabaseDocument(brokenProject.officialMountPointId!, 'properties.json', '{ "color": oops');
  // The premises: a read of either does fail.
  await expect(repos().characters.findById(broken.id)).rejects.toThrow(CharacterVaultUnavailableError);
  await expect(repos().projects.findById(brokenProject.id)).rejects.toThrow();
}, 240_000);

afterEach(() => {
  mend?.();
  mend = undefined;
  jest.restoreAllMocks();
});
afterAll(async () => { await instance?.stop(); });

describe('one project whose store cannot be read', () => {
  it("does not take a character's chats off the page", async () => {
    const chat = await chatOf([seat(sound.id)], { projectId: brokenProject.id });
    const res = await characterGet(get(`characters/${sound.id}?action=chats`), ctx(), sound.id);
    expect(res.status).toBe(200);
    const listed = ((await res.json()) as any).chats.find((c: any) => c.id === chat.id);
    expect(listed).toMatchObject({ id: chat.id, project: null });
  });

  it('does not empty the list of autonomous rooms', async () => {
    const room = await chatOf([seat(sound.id)], { projectId: brokenProject.id, chatType: 'autonomous' });
    const res = await roomsGet(get('system/autonomous-rooms'));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).rooms.find((r: any) => r.id === room.id)).toMatchObject({ projectName: null });
  });

  it('keeps its own store in the album list and the document picker, under its own heading', async () => {
    const chat = await chatOf([seat(sound.id)], { projectId: brokenProject.id });
    const albums = await handleGetPhotoAlbums(chat.id, ctx());
    expect(albums.status).toBe(200);
    const listed = ((await albums.json()) as any).albums;
    expect(listed.map((a: any) => a.name)).toContain('Sound');
    const own = brokenProject.officialMountPointId;
    expect(listed.filter((a: any) => a.mountPointId === own)).toEqual([expect.objectContaining({ kind: 'project' })]);

    const stores = await handleAccessibleStores(chat.id, ctx());
    expect(stores.status).toBe(200);
    const picker = (await stores.json()) as any;
    const ids = picker.stores.map((s: any) => s.id ?? s.mountPointId);
    expect(ids).toContain(sound.characterDocumentMountPointId);
    // The library button has it, so the list beside the button does not.
    expect(picker.projectLibrary).toMatchObject({ mountPointId: own });
    expect(ids).not.toContain(own);
  });
});

describe('a character whose vault cannot be read', () => {
  it('is not taken for one that owns no such scenario, which would clear the scene', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id)], { scenarioText: 'A tavern at dusk.' });
    const pick = handleSetScenario(post(`chats/${chat.id}?action=scenario`, { scenarioId: crypto.randomUUID() }), chat.id, ctx());
    await expect(pick).rejects.toThrow(CharacterVaultUnavailableError);
    expect((await repos().chats.findById(chat.id))?.scenarioText).toBe('A tavern at dusk.');
  });

  it('is still passed over when another character owns the scenario', async () => {
    const owner = await repos().characters.create({ name: 'Owner', controlledBy: 'llm' } as any);
    await repos().characters.addScenario(owner.id, { title: 'Rooftop', content: 'A rooftop in the rain.' } as any);
    const [scenario] = (await repos().characters.findById(owner.id))!.scenarios!;
    const chat = await chatOf([seat(broken.id), seat(owner.id)]);
    const res = await handleSetScenario(post(`chats/${chat.id}?action=scenario`, { scenarioId: scenario.id }), chat.id, ctx());
    expect(res.status).toBe(200);
    expect((await repos().chats.findById(chat.id))?.scenarioText).toContain('A rooftop in the rain.');
  });

  it('does not make a pasted Courier reply that was saved look like one that failed', async () => {
    const { chat, id, settle } = await parkedTurn(seat(broken.id));
    const res = await settle('resolve-external-turn');
    expect(res.status).toBe(200);
    expect(await repos().chats.findMessage(chat.id, id)).toMatchObject({ content: 'She folds the note away.' });
  });

  it('is not said to be missing from the chat when a custom tool is asked for as that character', async () => {
    const chat = await chatOf([seat(sound.id), seat(broken.id)]);
    const ask = (id: string) => customToolsGet(get(`chats/${chat.id}/custom-tools?action=presets&tool=unlock&asCharacterId=${id}`), paramsOf({ id: chat.id }));
    expect((await ask(broken.id)).status).toBe(503);
    expect((await ask(sound.id)).status).toBe(200);
    expect((await ask(crypto.randomUUID())).status).toBe(400);
  });

  it('can be handed back, and is not taken over by a request that then fails', async () => {
    const place = seat(broken.id);
    const chat = await chatOf([place, seat(sound.id)]);
    const start = handleImpersonate(post('x', { participantId: place.id }), chat.id, chat, ctx());
    await expect(start).rejects.toThrow(CharacterVaultUnavailableError);
    expect((await repos().chats.findById(chat.id))?.impersonatingParticipantIds ?? []).toEqual([]);

    const played = (await repos().chats.addImpersonation(chat.id, place.id))!;
    const stop = await handleStopImpersonate(post('x', { participantId: place.id }), chat.id, played, ctx());
    expect(stop.status).toBe(200);
    expect((await repos().chats.findById(chat.id))?.impersonatingParticipantIds).toEqual([]);
  });
});

describe('a chat update, in a chat with a character whose vault cannot be read', () => {
  it('is saved and answered as saved, and the seat keeps what could be read', async () => {
    const profile = await repos().connections.create({
      name: 'Pantry', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
    } as any);
    const place = seat(broken.id, { connectionProfileId: profile.id });
    const chat = await chatOf([place, seat(sound.id, { displayOrder: 1 })]);
    const res = await putChat(chat.id, { chat: { title: 'Renamed' } });
    expect(res.status).toBe(200);
    const answer = ((await res.json()) as any).chat;
    expect(answer.title).toBe('Renamed');
    expect(answer.participants).toHaveLength(2);
    expect(answer.participants[0]).toMatchObject({
      id: place.id, status: 'active', character: null, connectionProfile: { id: profile.id, name: 'Pantry' },
    });
    expect(answer.participants[1]).toMatchObject({ character: { name: 'Sound' } });
    expect((await repos().chats.findById(chat.id))?.title).toBe('Renamed');
  });

  it('changes nothing when it also removes that seat, whose going could not be announced', async () => {
    const place = seat(broken.id);
    const chat = await chatOf([place, seat(sound.id, { displayOrder: 1 })]);
    await expect(putChat(chat.id, { chat: { title: 'Renamed' }, turnMode: 'storyteller', removeParticipantId: place.id }))
      .rejects.toThrow(CharacterVaultUnavailableError);
    const stored = (await repos().chats.findById(chat.id))!;
    expect(stored.title).toBe('Kettle');
    expect(stored.turnMode ?? 'rotation').toBe('rotation');
    expect(stored.participants.find((p) => p.id === place.id)?.status).toBe('active');
  });
});

describe('a Courier turn that is settled while the database does not answer', () => {
  it.each([
    ['resolve-external-turn', 'connection_profiles'],
    ['resolve-external-turn', 'chats'],
    ['cancel-external-turn', 'chats'],
  ] as const)('%s is an error that can be tried again when %s cannot be read', async (action, table) => {
    const profile = await repos().connections.create({
      name: `Errand ${action} ${table}`, provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
    } as any);
    const { chat, id, settle } = await parkedTurn(seat(sound.id, { connectionProfileId: profile.id }));
    damage(table);
    expect((await settle(action)).status).toBe(500);
    mend?.();
    mend = undefined;
    expect(await repos().chats.findMessage(chat.id, id)).toMatchObject({
      content: '', pendingExternalPrompt: '# Continuing the conversation',
    });
    expect((await repos().chats.findById(chat.id))?.isPaused).toBe(true);
  });
});

describe('once a read that fails throws', () => {
  it('a turn mode that is set is answered as set', async () => {
    const chat = await chatOf([seat(sound.id)]);
    const { chats } = repos();
    const set = chats.setTurnMode.bind(chats);
    jest.spyOn(chats, 'setTurnMode').mockImplementation(async (...args) => {
      const written = await set(...args);
      damage('chats');
      return written;
    });
    const res = await asAfterTheFlip(() => putChat(chat.id, { turnMode: 'storyteller' }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).chat.turnMode).toBe('storyteller');
    mend?.();
    mend = undefined;
    expect((await chats.findById(chat.id))?.turnMode).toBe('storyteller');
  });

  it('a Concierge state that is set and announced is answered as set', async () => {
    const chat = await chatOf([seat(sound.id)]);
    const { chats } = repos();
    // The announcement is the flip's last step.
    const say = chats.addMessage.bind(chats);
    jest.spyOn(chats, 'addMessage').mockImplementation(async (...args) => {
      const said = await say(...args);
      damage('chats');
      return said;
    });
    const res = await asAfterTheFlip(() => putChat(chat.id, { conciergeState: 'locked' }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).chat).toMatchObject({ conciergeMode: 'locked', conciergeModeSetBy: 'operator' });
    mend?.();
    mend = undefined;
    expect((await chats.findById(chat.id))?.conciergeMode).toBe('locked');
  });

  it('a change of presence the room could not be told of is not made', async () => {
    const place = seat(sound.id);
    const chat = await chatOf([place, seat(sound.id, { displayOrder: 1 })]);
    const change = () => handleUpdateParticipantAction(post('x', { participantId: place.id, status: 'absent' }), chat.id, ctx());
    // The handler names the character for its log; the update names it again for the notice.
    const real = repos().characters.findById.bind(repos().characters);
    jest.spyOn(repos().characters, 'findById').mockImplementationOnce(async (id: string) => {
      const row = await real(id);
      damage('characters');
      return row;
    });
    await expect(asAfterTheFlip(change)).rejects.toMatchObject({ code: 'READ_FAILED' });
    mend?.();
    mend = undefined;
    expect((await repos().chats.findById(chat.id))?.participants.find((p) => p.id === place.id)?.status).toBe('active');

    // So the second try still finds a change to announce.
    expect((await change()).status).toBe(200);
    expect(await notices(chat.id)).toHaveLength(1);
  });

  it('a change that is saved is answered as saved, with the seat as it now is', async () => {
    const place = seat(sound.id);
    const chat = await chatOf([place, seat(sound.id, { displayOrder: 1 })]);
    // The seat is written twice, its status and then what follows from it.
    const { chats } = repos();
    const write = chats.updateParticipant.bind(chats);
    let writes = 0;
    jest.spyOn(chats, 'updateParticipant').mockImplementation(async (...args) => {
      const result = await write(...args);
      if (++writes === 2) damage('chats');
      return result;
    });
    const res = await asAfterTheFlip(() =>
      handleUpdateParticipantAction(post('x', { participantId: place.id, status: 'absent' }), chat.id, ctx()));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).chat.participants.find((p: any) => p.id === place.id)).toMatchObject({ status: 'absent', isActive: false });
  });

  it('clothes that are changed are not reported as unchanged', async () => {
    const chat = await chatOf([seat(sound.id)]);
    const hat = await repos().wardrobe.create({ characterId: sound.id, title: 'Bowler', types: ['accessories'] } as any);
    const { chats, wardrobeWear } = repos();
    const commit = wardrobeWear.commitEquippedOutfit.bind(wardrobeWear);
    jest.spyOn(wardrobeWear, 'commitEquippedOutfit').mockImplementation(async (...args) => {
      const outcome = await commit(...args);
      damage('chats');
      return outcome;
    });
    const res = await asAfterTheFlip(() =>
      handleEquipSlot(post('x', { characterId: sound.id, mode: 'wear', itemId: hat.id }), chat.id, ctx()));
    expect(res.status).toBe(200);
    mend?.();
    mend = undefined;
    expect(JSON.stringify(await chats.getEquippedOutfit(chat.id))).toContain(hat.id);
  });

  it('the Scenario Builder is not run on a cast that silently lost its characters', async () => {
    const run = jest.mocked(runScenarioBuilder);
    const profile = await repos().connections.create({
      name: 'Parlour', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {}, allowToolUse: true,
    } as any);
    const build = (characterIds: string[]) => builderPost(post('scenario-builder?action=build', {
      mode: 'in-world', location: 'A rooftop', time: 'dusk', connectionProfileId: profile.id, characterIds,
    }));
    // One broken vault costs that character and no more.
    expect((await build([sound.id, broken.id])).status).toBe(200);
    expect(run.mock.calls[0][0]).toMatchObject({ input: { characterIds: [sound.id] } });

    run.mockClear();
    damage('characters');
    const res = await asAfterTheFlip(() => build([sound.id]));
    expect(res.status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it('the tools of a chat that cannot be read are an error, not a list with everything available', async () => {
    const chat = await chatOf([seat(sound.id)]);
    damage('chats');
    expect((await asAfterTheFlip(() => toolsGet(get(`tools?chatId=${chat.id}`)))).status).toBe(500);
  });

  it('a reset of the built-ins that cannot be planned deletes nobody', async () => {
    const lorian = await repos().characters.create({ name: 'Lorian', controlledBy: 'llm' } as any);
    // Riya is not here, so the plan asks whether the id the seed gives her is free.
    const real = repos().characters.findByIdRaw.bind(repos().characters);
    jest.spyOn(repos().characters, 'findByIdRaw').mockImplementation(async (id: string) => {
      if (id !== lorian.id) damage('characters');
      return real(id);
    });
    const res = await asAfterTheFlip(() => charactersPost(post('characters?action=reset-builtins', {}), ctx()));
    expect(res.status).toBe(500);
    mend?.();
    mend = undefined;
    expect(await repos().characters.findById(lorian.id)).not.toBeNull();
  });

  it('a reset of the built-ins goes on when one of them is deleted elsewhere meanwhile (S11.P1)', async () => {
    for (const character of await repos().characters.findAll()) {
      if (['Lorian', 'Riya'].includes(character.name)) await repos().characters.delete(character.id);
    }
    const riya = await repos().characters.create({ name: 'Riya', controlledBy: 'llm' } as any);
    const lorian = await repos().characters.create({ name: 'Lorian', controlledBy: 'llm' } as any);
    const drop = repos().characters.delete.bind(repos().characters);
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      // The other window's delete lands first.
      await drop(id);
      return drop(id);
    });
    const res = await charactersPost(post('characters?action=reset-builtins', {}), ctx());
    expect(res.status).toBe(200);
    const now = (await repos().characters.findAll()).filter((character) => ['Lorian', 'Riya'].includes(character.name));
    expect(now.map((character) => character.id).sort()).toEqual([lorian.id, riya.id].sort());
  });
});
