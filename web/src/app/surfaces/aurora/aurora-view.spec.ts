import { computed, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '@/lib/foundry/subsystem-defaults';
import type { Group } from '@/lib/groups/group-page';
import { queryKeys } from '@/lib/query/keys';

import '../../editor/spec-harness';
import { clearBody, pressKey, pressMouse, settle } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { HIDES_BY_TAGS } from '../../ui/quick-hide-rule';
import { WorkspaceBackdropRegistry, provideSubsystemBackdropReporter } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { DisguisesDialog } from '../disguises/disguises-dialog';
import { AuroraView } from './aurora-view';
import { button, buttons, character, dialog, field, mountAurora, text, type } from './spec-harness';

const ADA = character({ id: 'c1', name: 'Ada', title: 'Engineer', description: '{{char}} minds {{user}}.', defaultPartnerName: 'Ottoline' });
const BERTRAM = character({ id: 'c2', name: 'Bertram', isFavorite: true, tags: ['t9'], _count: { chats: 1 } });
const WALTER = character({ id: 'c4', name: 'Walter the porter', npc: true, _count: { chats: 9 } });
const CORNELIUS = character({ id: 'c3', name: 'Cornelius', isFavorite: true, archivedAt: '2026-02-01T00:00:00.000Z' });

const LIST = 'GET /api/v1/characters';
const LIST_ALL = 'GET /api/v1/characters?archived=include';
const group = (id: string, name: string, members = 0): Group & { _count: { members: number } } => ({
  id,
  name,
  createdAt: '',
  updatedAt: '',
  _count: { members },
});

const shelf = () => [...document.querySelectorAll('.character-card h2 a')].map(text);
const card = (name: string) => [...document.querySelectorAll<HTMLElement>('.character-card')].find((one) => text(one).includes(name))!;

async function show(options: Parameters<typeof mountAurora>[1] = {}) {
  const routes: Record<string, RouteAnswer> = {
    [LIST]: { characters: [ADA, WALTER, BERTRAM] },
    [LIST_ALL]: { characters: [CORNELIUS, ADA, WALTER, BERTRAM] },
    ...options.routes,
  };
  const bed = await mountAurora(AuroraView, { ...options, routes });
  await bed.until(() => expect(text(bed.element)).not.toMatch(/Loading/));
  return { ...bed, workspace: bed.fixture.debugElement.injector.get(WorkspaceService) };
}

describe('qt-aurora-view', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows favourites first and bystanders last, and what each card says', async () => {
    await show();
    expect(text(document.querySelector('h1'))).toBe('Characters · Aurora');
    expect(shelf()).toEqual(['Bertram', 'Ada', 'Walter the porter']);
    const ada = card('Ada');
    expect(text(ada)).toContain('Engineer');
    expect(text(ada)).toContain('0 chats');
    expect(text(card('Bertram'))).toContain('1 chat');
    expect(text(ada)).toContain('Ada minds Ottoline.');
    expect(button('Favorite Bertram').getAttribute('aria-pressed')).toBe('true');
    expect(ada.querySelector('a[aria-label="Export Ada"]')!.getAttribute('href')).toBe('/api/v1/characters/c1?action=export&format=json');
  });

  it('hands Aurora’s picture to the workspace’s one backdrop', async () => {
    await show({ providers: [provideSubsystemBackdropReporter()] });
    const picture = DEFAULT_SUBSYSTEM_DEFINITIONS.aurora.backgroundImage;
    expect(picture).toBeTruthy();
    expect(TestBed.inject(WorkspaceBackdropRegistry).entries()['tab-aurora']).toEqual({ url: picture, isSalon: false });
  });

  it('brings the archived out at the end of the shelf, with neither Chat nor switches', async () => {
    const { until } = await show();
    button('Show Archived').click();
    await until(() => expect(shelf()).toEqual(['Bertram', 'Ada', 'Walter the porter', 'Cornelius']));
    const resting = card('Cornelius');
    expect(text(resting)).toContain('Resting in the archive');
    expect(resting.querySelector('[aria-pressed]')).toBeNull();
    expect(resting.querySelector('a[aria-label^="Export"]')).toBeNull();
    expect(button('Delete Cornelius', resting)).toBeTruthy();
    expect(button('Hide Archived').classList.contains('qt-toolbar-button-active')).toBe(true);
    button('Hide Archived').click();
    await until(() => expect(shelf()).toHaveLength(3));
  });

  it('leaves out what quick-hide hides', async () => {
    await show({ providers: [{ provide: HIDES_BY_TAGS, useValue: (ids?: readonly string[]) => !!ids?.includes('t9') }] });
    expect(shelf()).toEqual(['Ada', 'Walter the porter']);
  });

  it('invites a first character and a first group where there are none', async () => {
    const { element } = await show({ routes: { [LIST]: { characters: [] } } });
    expect(text(element)).toContain('No characters yet');
    expect(text(element)).toContain('No groups yet');
    expect(element.querySelectorAll('a[href="/aurora/new"]')).toHaveLength(2);
  });

  it('says why the list cannot be read', async () => {
    const { element } = await show({ routes: { [LIST]: jsonResponse({ error: 'boom' }, 500) } });
    expect(text(element)).toMatch(/^Error: /);
  });

  it('keeps the list, and an open dialog, when it cannot be refreshed', async () => {
    let down = false;
    const bed = await show({ routes: { [LIST]: () => (down ? jsonResponse({ error: 'Starting' }, 503) : { characters: [ADA] }) } });
    button('Create Group').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    const open = dialog();
    down = true;
    await bed.client.invalidateQueries({ queryKey: queryKeys.characters.lists });
    await bed.until(() => expect(bed.toasts().join()).toContain('The list of characters could not be refreshed'));
    expect(dialog()).toBe(open);
  });

  it('turns a switch in place, without reading the list again', async () => {
    const bed = await show({ routes: { 'POST /api/v1/characters/c1?action=toggle-carina': { character: { ...ADA, canBeCarina: true } } } });
    button('Carina answers (@-queries) for Ada').click();
    await bed.until(() => expect(button('Carina answers (@-queries) for Ada').getAttribute('aria-pressed')).toBe('true'));
    expect(bed.requests.filter((r) => r.url === '/api/v1/characters')).toHaveLength(1);
  });

  it('has the other lists, and the character’s own page, read again after a switch (#874)', async () => {
    const bed = await show({
      routes: { 'POST /api/v1/characters/c1?action=toggle-controlled-by': { character: { ...ADA, controlledBy: 'user' } } },
    });
    const stale = (key: readonly unknown[]) => bed.client.getQueryState(key)!.isInvalidated;
    const partners = queryKeys.characters.list({ controlledBy: 'user' });
    const others = [partners, queryKeys.characters.detail('c1')];
    // Kept though nothing reads them: the test client drops an unread answer at once.
    for (const queryKey of [...others, queryKeys.characters.detail('c2')]) {
      bed.client.setQueryDefaults(queryKey, { gcTime: Infinity });
      bed.client.setQueryData(queryKey, {});
    }
    button('You play Ada').click();
    await bed.until(() => expect(others.map(stale)).toEqual([true, true]));
    expect(stale(queryKeys.characters.detail('c2'))).toBe(false);
    expect(stale(queryKeys.characters.list())).toBe(false);
    expect(bed.requests.filter((r) => r.url === '/api/v1/characters')).toHaveLength(1);
  });

  it('says so in its own words when a switch will not turn', async () => {
    const bed = await show({ routes: { 'POST /api/v1/characters/c1?action=favorite': jsonResponse({ error: 'Some reason' }, 500) } });
    button('Favorite Ada').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Failed to toggle favorite']));
  });

  it('opens the character in place of the shelf from anywhere on the card but its buttons, and Back returns', async () => {
    const bed = await show({
      routes: {
        'GET /api/v1/characters/c1': { character: ADA },
        'GET /api/v1/characters/c1?action=stats': { stats: null, groups: [], vault: null },
        'GET /api/v1/characters?controlledBy=user': { characters: [] },
      },
    });
    const openTab = vi.spyOn(bed.workspace, 'openTab');
    button('Delete Ada').click();
    await settle(bed.fixture);
    expect(shelf()).toContain('Ada');
    button('Cancel', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());

    card('Ada').click();
    await bed.until(() => expect(text(document.querySelector('h1'))).toBe('Ada'));
    expect(shelf()).toEqual([]);
    // In this tab, not in one of its own.
    expect(openTab).not.toHaveBeenCalled();

    button('← Back to Characters').click();
    await bed.until(() => expect(shelf()).toContain('Ada'));
  });

  it('puts a group a link asks for in place of the open character, and Back returns to the shelf (#1038)', async () => {
    const bed = await show({
      routes: {
        'GET /api/v1/characters/c1': { character: ADA },
        'GET /api/v1/characters/c1?action=stats': { stats: null, groups: [], vault: null },
        'GET /api/v1/characters?controlledBy=user': { characters: [] },
        'GET /api/v1/groups/g1': { group: group('g1', 'The Regatta Set') },
      },
    });
    // The second time round, the link asks for the group it asked for before.
    for (let round = 0; round < 2; round++) {
      card('Ada').click();
      await bed.until(() => expect(text(document.querySelector('h1'))).toBe('Ada'));
      bed.payload.set({ groupId: 'g1' });
      await bed.until(() => expect(field<HTMLInputElement>('Group Name *').value).toBe('The Regatta Set'));
      expect(bed.element.querySelector('qt-character-page')).toBeNull();
      expect(dialog()).toBeNull();

      button('Go back').click();
      await bed.until(() => expect(shelf()).toContain('Ada'));
      expect(bed.element.querySelector('qt-character-page')).toBeNull();
    }
  });

  it('keeps a character open when its name becomes the title of a tab that once followed a group link (#1038)', async () => {
    const bed = await show({
      routes: {
        'GET /api/v1/characters/c1': { character: ADA },
        'GET /api/v1/characters/c1?action=stats': { stats: null, groups: [], vault: null },
        'GET /api/v1/characters?controlledBy=user': { characters: [] },
        'GET /api/v1/groups/g1': { group: group('g1', 'The Regatta Set') },
      },
      providers: [
        {
          // The workspace's own tab, which the character page renames.
          provide: WorkspaceTabRef,
          useFactory: (): WorkspaceTabRef => {
            const workspace = inject(WorkspaceService);
            const id = workspace.openTab('aurora', { groupId: 'g1' });
            return { id, tab: computed(() => workspace.tabs()[id]!), visible: signal(true) };
          },
        },
      ],
    });
    const tab = TestBed.inject(WorkspaceTabRef).tab;
    const groupShown = () => expect(field<HTMLInputElement>('Group Name *').value).toBe('The Regatta Set');
    await bed.until(groupShown);
    button('Go back').click();
    await bed.until(() => expect(shelf()).toContain('Ada'));

    const before = tab().title;
    card('Ada').click();
    await bed.until(() => expect(tab().title).not.toBe(before));
    await settle(bed.fixture);
    expect(bed.element.querySelector('qt-group-detail')).toBeNull();
    expect(bed.element.querySelector('qt-character-page')).not.toBeNull();

    // The same link, followed again, still leads to the group.
    bed.workspace.openTab('aurora', { groupId: 'g1' });
    await bed.until(groupShown);
    expect(bed.element.querySelector('qt-character-page')).toBeNull();
  });

  it('deletes with the choices made and says what went', async () => {
    let characters = [ADA, BERTRAM];
    const bed = await show({
      routes: {
        [LIST]: () => ({ characters }),
        'GET /api/v1/groups': () => ({ groups: [group('g1', 'The Regatta Set', characters.length)] }),
        'GET /api/v1/characters/c1?action=cascade-preview': {
          exclusiveChats: [{ id: 'x', title: 'Tea', messageCount: 1, lastMessageAt: null }],
          totalExclusiveImageCount: 0,
          memoryCount: 0,
        },
        'DELETE /api/v1/characters/c1?cascadeChats=true': () => ((characters = [BERTRAM]), { deletedChats: 1, deletedMemories: 2 }),
      },
    });
    button('Delete Ada').click();
    await bed.until(() => field<HTMLInputElement>('Delete exclusive chats').click());
    await settle(bed.fixture);
    button('Delete character and 1 chat').click();
    await bed.until(() => expect(shelf()).toEqual(['Bertram']));
    await bed.until(() => expect(dialog()).toBeNull());
    expect(bed.toasts()).toEqual(['Character deleted. 1 chat deleted. 2 memories deleted']);
    // The group's card counts its members again.
    await bed.until(() => expect(text(bed.element)).toContain('The Regatta Set 1 member'));
  });

  it('says which images were kept when a delete could not take them, and why a delete was refused', async () => {
    let answer: unknown = jsonResponse({ error: 'Nothing whatever has been deleted, for a list is damaged.' }, 409);
    const bed = await show({
      routes: {
        'GET /api/v1/characters/c1?action=cascade-preview': {
          exclusiveChats: [], exclusiveCharacterImageCount: 2, exclusiveChatImageCount: 0, totalExclusiveImageCount: 2, imagesUnchecked: null, memoryCount: 0,
        },
        'DELETE /api/v1/characters/c1?cascadeImages=true': () => answer,
      },
    });
    button('Delete Ada').click();
    await bed.until(() => field<HTMLInputElement>('Delete exclusive images').click());
    await settle(bed.fixture);
    button('Delete character and 2 images').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Nothing whatever has been deleted, for a list is damaged.']));
    expect(dialog()).not.toBeNull();

    answer = { deletedImages: 1, keptImages: 1, imagesUnchecked: null };
    button('Delete character and 2 images').click();
    await bed.until(() => expect(dialog()).toBeNull());
    expect(bed.toasts()).toContain('Character deleted. 1 image deleted. 1 image kept, being wanted elsewhere or unwilling to go');
  });

  it('makes a group and opens it in place, then comes back to the shelf', async () => {
    const groups = [group('g1', 'The Regatta Set', 1)];
    const bed = await show({
      routes: {
        'GET /api/v1/groups': () => ({ groups }),
        'POST /api/v1/groups': ({ body }) => {
          const made = group('g2', (body as { name: string }).name);
          groups.push(made);
          return { group: made };
        },
        'GET /api/v1/groups/g2': { group: group('g2', 'The Night Post') },
      },
    });
    expect(text(bed.element)).toContain('The Regatta Set 1 member');
    button('Create Group').click();
    await settle(bed.fixture);
    expect(button('Create').disabled).toBe(true);
    type(field<HTMLInputElement>('Group Name *'), 'The Night Post');
    await settle(bed.fixture);
    button('Create').click();
    await bed.until(() => expect(text(document.querySelector('h1'))).toBe('Edit Group'));
    await bed.until(() => expect(field<HTMLInputElement>('Group Name *').value).toBe('The Night Post'));
    expect(bed.requests.find((r) => r.method === 'POST')!.body).toEqual({ name: 'The Night Post', description: null });

    button('Go back').click();
    await bed.until(() => expect(text(bed.element)).toContain('The Night Post 0 members'));
  });

  it('closes an untouched new group at once, and asks before throwing a typed one away (#970)', async () => {
    const bed = await show();
    const open = async () => {
      button('Create Group').click();
      await bed.until(() => expect(dialog()).not.toBeNull());
    };
    await open();
    pressKey('Escape', dialog()!);
    await bed.until(() => expect(dialog()).toBeNull());

    for (const label of ['Group Name *', 'Description (optional)']) {
      await open();
      const words = field<HTMLInputElement>(label);
      type(words, 'The Night Post');
      pressMouse(dialog()!.parentElement!);
      await settle(bed.fixture);
      expect(field<HTMLInputElement>(label).value).toBe('The Night Post');
      pressKey('Escape', words);
      await bed.until(() => button('Keep editing').click());
      await bed.until(() => expect(document.querySelectorAll('[data-qt-modal]')).toHaveLength(1));
      expect(field<HTMLInputElement>(label).value).toBe('The Night Post');
      pressKey('Escape', words);
      await bed.until(() => button('Discard changes').click());
      await bed.until(() => expect(dialog()).toBeNull());
    }
  });

  it('follows a deep link into a group, and into another with none of the first one’s draft', async () => {
    const bed = await show({
      payload: { groupId: 'g1' },
      routes: { 'GET /api/v1/groups/g1': { group: group('g1', 'First') }, 'GET /api/v1/groups/g2': { group: group('g2', 'Second') } },
    });
    const name = () => field<HTMLInputElement>('Group Name *');
    await bed.until(() => expect(name().value).toBe('First'));
    // Nothing is unsaved, so nothing is asked.
    bed.payload.set({ groupId: 'g2' });
    await bed.until(() => expect(name().value).toBe('Second'));
    expect(dialog()).toBeNull();

    type(name(), 'Second, edited');
    bed.payload.set({ groupId: 'g1' });
    await bed.until(() => button('Discard changes', dialog()!).click());
    await bed.until(() => expect(name().value).toBe('First'));
  });

  it('keeps an edited group when the person will not leave it for the one a link asks for (#875)', async () => {
    const bed = await show({
      payload: { groupId: 'g1' },
      routes: {
        'GET /api/v1/groups/g1': { group: group('g1', 'First') },
        'GET /api/v1/groups/g2': { group: group('g2', 'Second') },
        'GET /api/v1/groups/g3': { group: group('g3', 'Third') },
      },
    });
    const name = () => field<HTMLInputElement>('Group Name *');
    await bed.until(() => expect(name().value).toBe('First'));
    type(name(), 'First, edited');
    bed.payload.set({ groupId: 'g2' });
    await bed.until(() => expect(dialog()).not.toBeNull());
    // Another link while the question stands does not ask a second one.
    bed.payload.set({ groupId: 'g3' });
    await settle(bed.fixture);
    expect(document.querySelectorAll('[data-qt-modal]')).toHaveLength(1);
    button('Keep editing', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    await settle(bed.fixture);
    expect(name().value).toBe('First, edited');

    // Asked again, the link asks again, and goes to the group it names.
    bed.payload.set({ groupId: 'g2' });
    await bed.until(() => button('Discard changes', dialog()!).click());
    await bed.until(() => expect(name().value).toBe('Second'));
  });

  it('asks one question when a link arrives while Back is being asked about, and goes where the link says (#875)', async () => {
    const bed = await show({
      payload: { groupId: 'g1' },
      routes: {
        'GET /api/v1/groups/g1': { group: group('g1', 'First') },
        'GET /api/v1/groups/g2': { group: group('g2', 'Second') },
      },
    });
    const name = () => field<HTMLInputElement>('Group Name *');
    await bed.until(() => expect(name().value).toBe('First'));
    type(name(), 'First, edited');
    button('Go back').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    bed.payload.set({ groupId: 'g2' });
    await settle(bed.fixture);
    expect(document.querySelectorAll('[data-qt-modal]')).toHaveLength(1);
    button('Discard changes', dialog()!).click();
    await bed.until(() => expect(name().value).toBe('Second'));
    expect(dialog()).toBeNull();
  });

  it('asks once before going back from an edited group to the shelf (#875)', async () => {
    const bed = await show({ payload: { groupId: 'g1' }, routes: { 'GET /api/v1/groups/g1': { group: group('g1', 'First') } } });
    await bed.until(() => type(field<HTMLInputElement>('Group Name *'), 'First, edited'));
    button('Go back').click();
    await bed.until(() => button('Discard changes', dialog()!).click());
    await bed.until(() => expect(shelf()).toContain('Ada'));
    await settle(bed.fixture);
    expect(dialog()).toBeNull();
  });

  it('asks before a group goes, naming it (#272)', async () => {
    const bed = await show({
      routes: { 'GET /api/v1/groups': { groups: [group('g1', 'The Regatta Set')] }, 'DELETE /api/v1/groups/g1': { success: true } },
    });
    const deletes = () => bed.requests.filter((r) => r.method === 'DELETE');
    button('Delete The Regatta Set').click();
    await bed.until(() => expect(text(dialog())).toContain('Shall the group "The Regatta Set" be dissolved? This cannot be undone.'));
    button('Cancel', dialog()!).click();
    await settle(bed.fixture);
    expect(deletes()).toHaveLength(0);
    button('Delete The Regatta Set').click();
    await bed.until(() => button('Delete group', dialog()!).click());
    await bed.until(() => expect(bed.toasts()).toEqual(['Group deleted successfully!']));
    expect(deletes()).toHaveLength(1);
  });

  it('puts the built-in characters back, once asked twice', async () => {
    const bed = await show({ routes: { 'POST /api/v1/characters?action=reset-builtins': { success: true } } });
    button('Reset Built-in Characters').click();
    await settle(bed.fixture);
    expect(dialog()!.getAttribute('role')).toBe('alertdialog');
    button('Reset Built-ins').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Built-in characters reset successfully.']));
    expect(dialog()).toBeNull();
  });

  it('keeps the import dialog open when the card is refused', async () => {
    const bed = await show({ routes: { 'POST /api/v1/characters?action=import': jsonResponse({ error: 'No' }, 400) } });
    button('Import from SillyTavern').click();
    await settle(bed.fixture);
    expect(field<HTMLInputElement>('Select a SillyTavern character card (PNG, CharX or JSON)').accept).toBe('.png,.json,.charx');
    dialog()!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await bed.until(() =>
      expect(bed.toasts()).toEqual(["Failed to import character. Make sure it's a valid SillyTavern PNG or JSON file."]),
    );
    expect(dialog()).not.toBeNull();
    // It can be tried again.
    await bed.until(() => expect(button('Import', dialog()!).disabled).toBe(false));
  });

  it('sends a card once, however often Import is pressed while it is on its way (#877)', async () => {
    let answer!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => (answer = resolve));
    const bed = await show({ routes: { 'POST /api/v1/characters?action=import': () => held } });
    const imports = () => bed.requests.filter((r) => r.method === 'POST');
    const press = () => dialog()!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    button('Import from SillyTavern').click();
    await settle(bed.fixture);
    press();
    press();
    await bed.until(() => expect(button('Importing...', dialog()!).disabled).toBe(true));
    expect(button('Cancel', dialog()!).disabled).toBe(true);
    press();
    await settle(bed.fixture);
    expect(imports()).toHaveLength(1);

    answer(jsonResponse({ character: ADA }));
    await bed.until(() => expect(dialog()).toBeNull());
    expect(bed.toasts()).toEqual(['Character imported successfully!']);
    expect(imports()).toHaveLength(1);
  });

  it('opens the Disguises library, on Quilltap General’s shelf', async () => {
    await show();
    const open = vi.spyOn(TestBed.inject(DisguisesDialog), 'open').mockImplementation(() => {});
    button('Disguises').click();
    expect(open).toHaveBeenCalledWith();
  });

  it('opens the lore wizard, and closes it when nothing is typed', async () => {
    const bed = await show();
    button('Summon From Lore').click();
    await bed.until(() => expect(text(dialog())).toContain('Upload Source Files'));
    button('Close').click();
    await settle(bed.fixture);
    expect(buttons('Close')).toHaveLength(0);
  });
});
