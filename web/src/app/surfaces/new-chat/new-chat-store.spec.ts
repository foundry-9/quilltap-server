import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { NewChatOptions } from '@/lib/ui/new-chat/new-chat-form';
import type { Character } from '@/lib/ui/new-chat/types';

import { ToastService } from '../../ui/toast.service';
import { NewChatStore } from './new-chat-store';
import { ATRIUM, MINA, MOOR, ODILE, PROFILE_ID, TOBIAS, WREN, newChatBed, type FakeServer } from './testing';

/** The store as the dialog has it, once the roster has seeded the cast. */
async function open(
  options: NewChatOptions = {},
  server: Partial<FakeServer> = {},
  extra: Parameters<typeof newChatBed>[2] = {},
) {
  const bed = newChatBed(options, server, { ...extra, providers: [NewChatStore] });
  const store = TestBed.inject(NewChatStore);
  await until(() => expect(store.castSeeded()).toBe(true));
  return { ...bed, store };
}

/** Wait for `check`, letting effects run between tries. */
const until = (check: () => void) =>
  vi.waitFor(() => {
    TestBed.tick();
    check();
  });

/** Choose Odile, which seats Wren (the instance's only persona) beside her. */
async function withOdile(bed: Awaited<ReturnType<typeof open>>) {
  bed.store.toggleCharacter(ODILE);
  await until(() => {
    expect(bed.store.selectedCharacters()).toHaveLength(2);
    expect(bed.store.defaults()).not.toBeNull();
  });
}

const seats = (store: NewChatStore) => store.selectedCharacters().map((sc) => [sc.character.id, sc.controlledBy]);

const withPartner = (id: string | null): Character => ({ ...ODILE, defaultPartnerId: id });

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('the create request: absent means default', () => {
  it('sends only the cast for an untouched form, while showing the server defaults', async () => {
    const bed = await open();
    await withOdile(bed);

    expect(bed.store.state().roleplayTemplateId).toBe('tpl-solo');
    expect(bed.store.state().scenarioSelection).toEqual({ kind: 'general', path: MOOR.path });

    expect(await bed.store.create()).toBe(true);
    expect(bed.created()).toEqual({
      participants: [
        { type: 'CHARACTER', characterId: ODILE.id, connectionProfileId: PROFILE_ID, controlledBy: 'llm' },
        { type: 'CHARACTER', characterId: WREN.id, controlledBy: 'user' },
      ],
    });
    expect(bed.openTab).toHaveBeenCalledWith('salon', { chatId: 'chat-new' }, undefined);
    expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toEqual(['Chat created!']);
  });

  it('adds only the project, the continuation and the chat type it was opened with', async () => {
    const bed = await open({
      projectId: 'proj-1',
      continuationFromChatId: 'chat-old',
      initialSelectedCharacterIds: [ODILE.id],
      initialUserCharacterIds: [WREN.id],
    });
    await bed.store.create();
    expect(Object.keys(bed.created()).sort()).toEqual(['continuationFromChatId', 'participants', 'projectId']);
    expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toEqual(['Conversation continued in a new chat!']);
  });

  it('makes a room of two and goes to the rooms card', async () => {
    const bed = await open({ initialAutonomous: true });
    bed.store.toggleCharacter(ODILE);
    bed.store.toggleCharacter(WREN);
    // Nobody is played in a room, a persona included.
    expect(seats(bed.store)).toEqual([[ODILE.id, 'llm'], [WREN.id, 'llm']]);
    await bed.store.create();
    expect(Object.keys(bed.created()).sort()).toEqual(['chatType', 'participants']);
    expect(bed.created()['chatType']).toBe('autonomous');
    expect(bed.openTab.mock.calls[0]?.[0]).toBe('settings');
    expect(bed.openTab.mock.calls[0]?.[1]).toMatchObject({ section: 'autonomous-rooms' });
  });

  it('reads the defaults for the cast, the seats played, the project and the mode', async () => {
    const bed = await open({ projectId: 'proj-1' });
    await withOdile(bed);
    const reads = bed.requests.filter((r) => r.url.includes('casting-defaults'));
    const params = new URL(reads.at(-1)!.url, 'http://x').searchParams;
    expect(params.get('characterIds')).toBe(`${ODILE.id},${WREN.id}`);
    expect(params.get('userCharacterIds')).toBe(WREN.id);
    expect(params.get('projectId')).toBe('proj-1');
    expect(params.get('chatType')).toBe('salon');
  });

  it('says why a chat was refused, and stays', async () => {
    const bed = await open({}, { create: () => Response.json({ error: 'The ledger is closed.' }, { status: 400 }) });
    await withOdile(bed);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await bed.store.create()).toBe(false);
    quiet.mockRestore();
    expect(TestBed.inject(ToastService).toasts().map((t) => t.message)).toEqual(['The ledger is closed.']);
    expect(bed.openTab).not.toHaveBeenCalled();
  });
});

describe('the overrides', () => {
  it('sends each only once changed', async () => {
    const bed = await open();
    await withOdile(bed);
    bed.store.setConciergeState('locked');
    bed.store.setRoleplayTemplate(null);
    bed.store.setImageProfile(null);
    bed.store.setAvatarGeneration(false);
    bed.store.setTimestampConfig({ mode: 'NONE' } as never);
    bed.store.setOutfitSelections([
      { characterId: ODILE.id, mode: 'none' },
      { characterId: 'long-gone', mode: 'none' },
    ]);
    expect(bed.store.state().roleplayTemplateId).toBeNull();
    await bed.store.create();
    expect(bed.created()).toMatchObject({
      conciergeState: 'locked',
      roleplayTemplateId: null,
      imageProfileId: null,
      avatarGenerationEnabled: false,
      timestampConfig: { mode: 'NONE' },
      outfitSelections: [{ characterId: ODILE.id, mode: 'none' }],
    });
  });

  it('drops an outfit or disguise list that is empty again', async () => {
    const { store } = await open();
    store.setOutfitSelections([{ characterId: ODILE.id, mode: 'none' }]);
    store.setDisguiseSelections([{ characterId: ODILE.id, mode: 'none' }]);
    expect(Object.keys(store.overrides())).toEqual(['outfitSelections', 'disguiseSelections']);
    store.setOutfitSelections([]);
    store.setDisguiseSelections([]);
    expect(store.overrides()).toEqual({});
  });

  it('sends only the room fields that were changed, in milliseconds', async () => {
    const bed = await open({ initialAutonomous: true });
    bed.store.toggleCharacter(ODILE);
    bed.store.toggleCharacter(TOBIAS);
    bed.store.updateAutonomous({ budgetMaxTurns: 12 });
    bed.store.updateAutonomous({ scheduleFreshnessHours: 2 });
    await bed.store.create();
    const { participants: _cast, ...rest } = bed.created();
    expect(rest).toEqual({ chatType: 'autonomous', budgetMaxTurns: 12, scheduleFreshnessWindowMs: 7_200_000 });
  });

  it('starts a continuation from its source chat’s choices', async () => {
    const { store } = await open({
      continuationFromChatId: 'chat-old',
      initialSelectedCharacterIds: [ODILE.id],
      initialConciergeState: 'unmoderated',
      initialAvatarGenerationEnabled: true,
    });
    expect(store.state().conciergeState).toBe('unmoderated');
    expect(store.state().avatarGenerationEnabled).toBe(true);
  });

  it('re-seeds the defaults when the cast changes, never an override', async () => {
    const bed = await open();
    await withOdile(bed);
    bed.store.setConciergeState('unmoderated');
    bed.store.toggleCharacter(TOBIAS);
    await until(() => expect(bed.store.state().roleplayTemplateId).toBe('tpl-duet'));
    expect(bed.store.state().scenarioSelection).toEqual({ kind: 'general', path: ATRIUM.path });
    expect(bed.store.state().conciergeState).toBe('unmoderated');
  });
});

describe('the scenario is one unit', () => {
  it('sends notes with the preset showing beside them, and calls them typed work', async () => {
    const bed = await open();
    await withOdile(bed);
    expect(bed.store.hasTypedWork()).toBe(false);
    bed.store.setScenarioNotes('And it is raining.');
    expect(bed.store.hasTypedWork()).toBe(true);
    await bed.store.create();
    expect(bed.created()).toMatchObject({ generalScenarioPath: MOOR.path, scenario: 'And it is raining.' });
  });

  it('keeps typed notes beneath a picked preset, and clears them for one that replaces them', async () => {
    const { store } = await open();
    store.setScenarioNotes('A lamp is out.');
    store.setScenarioSelection({ kind: 'general', path: ATRIUM.path });
    expect(store.overrides().scenario).toEqual({ selection: { kind: 'general', path: ATRIUM.path }, notes: 'A lamp is out.' });
    store.replaceScenario({ kind: 'general', path: MOOR.path });
    expect(store.overrides().scenario?.notes).toBe('');
  });

  it('drops a character’s own scenario when the cast changes, keeping the notes', async () => {
    const { store } = await open();
    store.setScenarioNotes('notes');
    store.setScenarioSelection({ kind: 'character', scenarioId: 'sc-1' });
    store.toggleCharacter(ODILE);
    expect(store.overrides().scenario).toEqual({ selection: { kind: 'custom' }, notes: 'notes' });
  });

  it('takes a scene from the Host as the custom scenario', async () => {
    const { store } = await open();
    store.useBuiltScene('A scene from the Host.');
    expect(store.overrides().scenario).toEqual({ selection: { kind: 'custom' }, notes: 'A scene from the Host.' });
  });

  it('selects a scene just filed when the re-read tiers offer it, and not otherwise', async () => {
    const bed = await open();
    bed.store.useBuiltScene('Dawn on the downs.');
    await bed.store.builtSceneSaved({ kind: 'general', path: 'Scenarios/downs.md' });
    expect(bed.store.overrides().scenario?.selection).toEqual({ kind: 'custom' });

    bed.server.generalScenarios = [{ ...MOOR, path: 'Scenarios/downs.md' }];
    await bed.store.builtSceneSaved({ kind: 'general', path: 'Scenarios/downs.md' });
    expect(bed.store.overrides().scenario).toEqual({ selection: { kind: 'general', path: 'Scenarios/downs.md' }, notes: '' });
  });

  it('adds a scene filed with the one LLM character to their list and selects it', async () => {
    const bed = await open();
    await withOdile(bed);
    await bed.store.builtSceneSaved({ kind: 'character', characterId: ODILE.id, scenarioId: 's9', title: 'Quay', content: 'Fog.' });
    expect(bed.store.overrides().scenario?.selection).toEqual({ kind: 'character', scenarioId: 's9' });
    expect(bed.store.singleLlm()?.character.scenarios).toEqual([{ id: 's9', title: 'Quay', content: 'Fog.' }]);
  });
});

describe('the default seat (#466, #671)', () => {
  it('seats the partner when the dialog is opened for a character', async () => {
    const { store } = await open({ initialCharacterId: ODILE.id }, { characters: [withPartner(MINA.id), WREN, MINA] });
    expect(seats(store)).toEqual([[ODILE.id, 'llm'], [MINA.id, 'user']]);
  });

  it('waits out a re-read of a cached roster before choosing', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } } });
    queryClient.setQueryData(queryKeys.characters.list(), { characters: [withPartner(MINA.id), WREN, MINA] });
    const { store } = await open(
      { initialCharacterId: ODILE.id },
      { characters: [withPartner(WREN.id), WREN, MINA], rosterDelayMs: 100 },
      { queryClient },
    );
    expect(seats(store)).toEqual([[ODILE.id, 'llm'], [WREN.id, 'user']]);
  });

  it('offers no roster to pick from until a cached one has been re-read', async () => {
    // Picked and ticked during the re-read, this character read as the
    // operator's choice of seat, and their own character never joined.
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 0 } } });
    queryClient.setQueryData(queryKeys.characters.list(), { characters: [ODILE, TOBIAS, WREN] });
    queryClient.setQueryData(queryKeys.connectionProfiles.all, { profiles: [{ id: PROFILE_ID, name: 'Lamplight' }] });
    newChatBed({}, { rosterDelayMs: 60 }, { queryClient, providers: [NewChatStore] });
    const store = TestBed.inject(NewChatStore);
    TestBed.tick();
    expect(store.characters()).toHaveLength(3);
    expect(store.loading()).toBe(true);

    await until(() => expect(store.loading()).toBe(false));
    expect(store.castSeeded()).toBe(true);
    store.toggleCharacter(TOBIAS);
    TestBed.tick();
    store.setSeatPlayed(TOBIAS.id, true);
    expect(seats(store)).toEqual([[TOBIAS.id, 'user'], [WREN.id, 'user']]);
  });

  it('seats the partner a roster refresh brings', async () => {
    const bed = await open({ initialCharacterId: ODILE.id }, { characters: [withPartner(null), WREN, MINA] });
    expect(seats(bed.store)).toEqual([[ODILE.id, 'llm']]);
    expect(bed.store.blocker()).toBe('Choose at least one character to chat as.');

    bed.server.characters = [withPartner(WREN.id), WREN, MINA];
    await bed.queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
    await until(() => expect(seats(bed.store)).toEqual([[ODILE.id, 'llm'], [WREN.id, 'user']]));
    expect(bed.store.blocker()).toBeNull();
  });

  it('never adds back someone the operator removed', async () => {
    const bed = await open({ initialCharacterId: ODILE.id });
    expect(seats(bed.store)).toHaveLength(2);
    TestBed.tick();
    bed.store.removeCharacter(WREN.id);
    TestBed.tick();
    await bed.queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
    TestBed.tick();
    expect(seats(bed.store)).toEqual([[ODILE.id, 'llm']]);
  });

  it('stands aside for a continuation, which brings its own seats', async () => {
    const { store } = await open(
      { continuationFromChatId: 'old', initialSelectedCharacterIds: [ODILE.id], initialUserCharacterIds: [] },
      { characters: [withPartner(WREN.id), WREN] },
    );
    TestBed.tick();
    expect(seats(store)).toEqual([[ODILE.id, 'llm']]);
  });

  it('ticks every seat a continuation’s operator played', async () => {
    const { store } = await open({
      continuationFromChatId: 'old',
      initialSelectedCharacterIds: [ODILE.id],
      initialUserCharacterIds: [WREN.id, TOBIAS.id],
    });
    expect(seats(store)).toEqual([[ODILE.id, 'llm'], [WREN.id, 'user'], [TOBIAS.id, 'user']]);
  });

  it('brings a persona picked by hand in ticked', async () => {
    const { store } = await open({}, { characters: [ODILE, WREN, MINA] });
    store.toggleCharacter(WREN);
    store.toggleCharacter(MINA);
    expect(seats(store)).toEqual([[WREN.id, 'user'], [MINA.id, 'user']]);
  });
});

describe('the mode and the ticks', () => {
  it('hands every played seat to the AI for a room, and ticks them again after', async () => {
    const { store } = await open();
    store.toggleCharacter(ODILE);
    store.toggleCharacter(TOBIAS);
    store.setSeatPlayed(TOBIAS.id, true);
    store.setAutonomousEnabled(true);
    expect(seats(store)).toEqual([[ODILE.id, 'llm'], [TOBIAS.id, 'llm']]);
    // An AI seat needs a profile, and takes the character's own or the first.
    expect(store.selectedCharacters()[1]?.connectionProfileId).toBe(PROFILE_ID);
    store.setAutonomousEnabled(false);
    expect(seats(store)).toEqual([[ODILE.id, 'llm'], [TOBIAS.id, 'user']]);
  });

  it('gives a seat its profile, prompt and subprompts', async () => {
    const { store } = await open();
    store.toggleCharacter(ODILE);
    store.setConnectionProfile(ODILE.id, '');
    store.setSystemPrompt(ODILE.id, 'sp-2');
    store.setSubprompts(ODILE.id, ['sub-1']);
    expect(store.selectedCharacters()[0]).toMatchObject({
      connectionProfileId: '',
      selectedSystemPromptId: 'sp-2',
      selectedSubpromptIds: ['sub-1'],
    });
    store.toggleCharacter(WREN);
    expect(store.blocker()).toBe('Choose a connection profile for Odile Marchbanks.');
  });
});
