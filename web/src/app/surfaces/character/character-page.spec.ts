import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { queryKeys } from '@/lib/query/keys';
import { DEFAULT_TIMESTAMP_CONFIG } from '@/lib/ui/settings/chat-settings-options';

import { clearBody, settle } from '../../testing/dom';
import { button, buttons, dialog, field, mountAurora, text, type } from '../aurora/spec-harness';
import { WorkspaceBackdropRegistry } from '../../workspace/workspace-backdrop';
import { AtlasDialog } from '../atlas/atlas-dialog';
import { DisguisesDialog } from '../disguises/disguises-dialog';
import { InventoryDialog } from '../inventory/inventory-dialog';
import { NewChatDialogs } from '../new-chat/new-chat-dialogs';
import { CharacterHeader, type HeaderAction } from './character-header';
import { CharacterPage } from './character-page';
import { WardrobeDialog } from '../wardrobe/wardrobe-dialog';
import { DETAIL, ID, card, choose, editor, openPage, puts, refusal, saveState, server, writes } from './spec-harness';

const nameField = () => document.querySelector<HTMLInputElement>('input[placeholder="What everyone calls them"]')!;
const blur = (input: HTMLElement) => input.dispatchEvent(new FocusEvent('blur'));
const headerOf = (bed: Awaited<ReturnType<typeof openPage>>) =>
  bed.fixture.debugElement.query(By.directive(CharacterHeader)).componentInstance as CharacterHeader;
const ask = (bed: Awaited<ReturnType<typeof openPage>>, action: HeaderAction) => headerOf(bed).asked.emit(action);

describe('qt-character-page', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('a blank character', () => {
    it('Details shows every fact and every Dossier field, the empty ones with their hint', async () => {
      const bed = await openPage(server().routes);
      expect(nameField().value).toBe('Ada');
      for (const label of ['Title', 'Pronouns', 'Birthday']) expect(field(label)).toBeTruthy();
      expect(document.querySelector('input[aria-label="Add alias"]')).not.toBeNull();
      for (const label of ['Identity', 'Description', 'Manifesto', 'Personality', 'First Message', 'Example Dialogues']) {
        expect(editor(bed.fixture.debugElement, label).getMarkdown()).toBe('');
      }
      expect(text(card('Dossier'))).toContain('Written as:');
      expect(text(card('Metadata'))).toContain('No keys of your own yet.');
    });

    it('turns to each section', async () => {
      const bed = await openPage(server().routes);
      const nav = () => document.querySelector('nav[aria-label="Character sections"]')!;
      const heads = () => [...document.querySelectorAll('section h2')].map(text);
      const expected: Record<string, string[]> = {
        Prompts: ['Scenarios'],
        Appearance: ['Physical description', 'Photos'],
        Abilities: ['Trust & perception', 'Tools & talents', 'Wardrobe & inventory', 'Control'],
        'Chat Defaults': ['Connection profile', 'Conversation partner'],
        History: ['Conversations', 'Memories'],
        Details: ['Facts', 'Dossier', 'Vault', 'Metadata'],
      };
      for (const [name, titles] of Object.entries(expected)) {
        button(name, nav()).click();
        await settle(bed.fixture);
        for (const title of titles) expect(heads().some((one) => one.startsWith(title)), `${name}: ${title} in ${heads()}`).toBe(true);
      }
    });
  });

  describe('saving', () => {
    it('sends a text field when it is left, one field alone, and folds it into the row', async () => {
      const state = server();
      const bed = await openPage(state.routes);
      expect(saveState()).toBe('saved');
      type(nameField(), ' Ada Quill ');
      await settle(bed.fixture);
      expect(saveState()).toBe('editing');
      expect(puts(bed)).toEqual([]);
      blur(nameField());
      await bed.until(() => expect(saveState()).toBe('saved'));
      expect(puts(bed)).toEqual([{ name: 'Ada Quill' }]);
      expect(text(document.querySelector('h1'))).toBe('Ada Quill');
      expect(nameField().value).toBe('Ada Quill');
    });

    it('holds an empty name back, saying why', async () => {
      const bed = await openPage(server().routes);
      type(nameField(), '');
      blur(nameField());
      await settle(bed.fixture);
      expect(text(document.querySelector('[role="alert"]'))).toBe('A character must have a name.');
      expect(nameField().getAttribute('aria-invalid')).toBe('true');
      expect(puts(bed)).toEqual([]);
    });

    it('holds half-filled custom pronouns back alone, saying why, and the other fields save', async () => {
      const state = server();
      const bed = await openPage(state.routes);
      choose(field<HTMLSelectElement>('Pronouns'), 'Custom');
      await settle(bed.fixture);
      type(field('Subject'), 'ze');
      blur(field('Subject'));
      type(field('Title'), 'The rival');
      blur(field('Title'));
      await bed.until(() => expect(puts(bed)).toEqual([{ title: 'The rival' }]));
      await bed.until(() => expect(saveState()).toBe('held'));
      expect(text(document.querySelector('[data-save-state]'))).toContain('Pronouns not saved');
      expect(text(document.querySelector('[role="alert"]'))).toContain('object and possessive');
      expect(field('Object').getAttribute('aria-invalid')).toBe('true');
      type(field('Object'), 'zir');
      await settle(bed.fixture);
      type(field('Possessive'), 'zirs');
      blur(field('Possessive'));
      await bed.until(() => expect(saveState()).toBe('saved'));
      expect(state.character().pronouns).toEqual({ subject: 'ze', object: 'zir', possessive: 'zirs' });
      expect(document.querySelector('[role="alert"]')).toBeNull();
    });

    it('says under a prompt that it is over its limit', async () => {
      const bed = await openPage(server().routes);
      button('Appearance', document.querySelector('nav[aria-label="Character sections"]')!).click();
      await settle(bed.fixture);
      const frame = document.querySelector('[role="group"][aria-label="Short Prompt"]')!;
      frame.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      editor(bed.fixture.debugElement, 'Short Prompt').prependText('x'.repeat(351));
      await bed.until(() => expect(text(document.querySelector('[role="alert"]'))).toContain('350 characters'));
      frame.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await bed.until(() => expect(saveState()).toBe('held'));
      expect(puts(bed)).toEqual([]);
    });

    it('a Dossier edit is a draft first; leaving the field sends it', async () => {
      const bed = await openPage(server({ personality: 'Dry.' }).routes);
      const personality = editor(bed.fixture.debugElement, 'Personality');
      const frame = document.querySelector('[role="group"][aria-label="Personality"]')!;
      frame.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      personality.prependText('Wry.');
      await bed.until(() => expect(saveState()).toBe('saving'));
      // Not sent yet: it goes when the typing has rested, or the field is left.
      expect(puts(bed)).toEqual([]);
      frame.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      await bed.until(() => expect(puts(bed)).toHaveLength(1));
      expect(Object.keys(puts(bed)[0] as object)).toEqual(['personality']);
      expect((puts(bed)[0] as { personality: string }).personality).toContain('Wry.');
    });

    it('takes a value written elsewhere into an editor nobody is in', async () => {
      const state = server({ identity: 'The clerk.' });
      const bed = await openPage(state.routes);
      state.rewrite({ identity: 'The harbour clerk.' });
      await bed.client.invalidateQueries({ queryKey: queryKeys.characters.detail('c1') });
      await bed.until(() => expect(editor(bed.fixture.debugElement, 'Identity').getMarkdown()).toBe('The harbour clerk.'));
      expect(puts(bed)).toEqual([]);
    });

    it('keeps the words of a save that failed, and Retry sends them', async () => {
      let refuse = true;
      const state = server();
      const put = state.routes[`PUT ${DETAIL}`] as (request: unknown) => unknown;
      const bed = await openPage({ ...state.routes, [`PUT ${DETAIL}`]: (request) => (refuse ? refusal('The ink ran out', 500) : put(request)) });
      type(nameField(), 'Ada Quill');
      blur(nameField());
      await bed.until(() => expect(saveState()).toBe('error'));
      expect(text(document.querySelector('[data-save-state]'))).toContain('Could not save Name —');
      expect(nameField().value).toBe('Ada Quill');
      refuse = false;
      button('Retry').click();
      await bed.until(() => expect(saveState()).toBe('saved'));
      expect(state.character().name).toBe('Ada Quill');
    });

    it('sends what is pending when the page goes', async () => {
      const bed = await openPage(server().routes);
      type(nameField(), 'Ada Quill');
      bed.fixture.destroy();
      await vi.waitFor(() => expect(puts(bed)).toEqual([{ name: 'Ada Quill' }]));
    });

    it('re-reads the lists after a field they carry has landed, and leaves them be for another', async () => {
      const bed = await openPage(server().routes);
      const reads = () => bed.requests.filter(({ url }) => url === '/api/v1/characters?controlledBy=user').length;
      expect(reads()).toBe(1);
      choose(field('Pronouns'), 'She/Her/Her');
      await bed.until(() => expect(puts(bed)).toHaveLength(1));
      await bed.until(() => expect(saveState()).toBe('saved'));
      expect(reads()).toBe(1);
      type(nameField(), 'Ada Quill');
      await settle(bed.fixture);
      expect(reads()).toBe(1);
      blur(nameField());
      await bed.until(() => expect(reads()).toBe(2));
      const asked = bed.requests.map(({ method, url }) => `${method} ${url}`);
      expect(asked.lastIndexOf('GET /api/v1/characters?controlledBy=user')).toBeGreaterThan(asked.lastIndexOf(`PUT ${DETAIL}`));
    });
  });

  describe('Abilities', () => {
    const show = async (state = server()) => {
      const bed = await openPage(state.routes, { initialSection: 'abilities' });
      return bed;
    };

    it('a switch saves at once', async () => {
      const bed = await show();
      field<HTMLInputElement>('Can answer @-queries (Carina)').click();
      await bed.until(() => expect(puts(bed)).toEqual([{ canBeCarina: true }]));
      field<HTMLInputElement>('You play this character').click();
      await bed.until(() => expect(puts(bed)[1]).toEqual({ controlledBy: 'user' }));
      await bed.until(() => expect(text(document.querySelector('.qt-character-header'))).toContain('Played by you'));
    });

    it('goes back, and says the server’s sentence, when a switch is refused', async () => {
      const state = server({}, { [`PUT ${DETAIL}`]: refusal('Not while they are singing') });
      const bed = await show(state);
      const carina = () => field<HTMLInputElement>('Can answer @-queries (Carina)');
      carina().click();
      await bed.until(() => expect(bed.toasts()).toEqual(['Not while they are singing']));
      await bed.until(() => expect(carina().checked).toBe(false));
    });

    it('lets them choose their opening outfit', async () => {
      const bed = await show(server());
      bed.element.querySelector<HTMLInputElement>('qt-can-choose-outfit-toggle input')!.click();
      await bed.until(() => expect(puts(bed)).toEqual([{ canChooseOutfit: true }]));
    });

    it('a permission is always, never or as the house has it', async () => {
      const bed = await show(server({ canManageInventory: null } as never));
      const manages = field<HTMLSelectElement>('Manages inventory');
      expect(text(manages.selectedOptions[0])).toBe('Inherit — currently enabled');
      expect(text(card('Wardrobe & inventory'))).toContain('Inherited from the house default');
      const values = [...manages.options].map((one) => one.value);
      for (const [at, stored] of [
        [1, true],
        [2, false],
        [0, null],
      ] as const) {
        choose(field('Manages inventory'), values[at]);
        await bed.until(() => expect(puts(bed).at(-1)).toEqual({ canManageInventory: stored }));
      }
    });
  });

  it('Chat Defaults: "No default profile" sends null, so the stored one is cleared (#237)', async () => {
    const bed = await openPage(
      {
        ...server({ defaultConnectionProfileId: 'p1' }).routes,
        'GET /api/v1/connection-profiles': { profiles: [{ id: 'p1', name: 'The Oracle', provider: 'OPENAI', modelName: 'm' }] },
      },
      { initialSection: 'chat-defaults' },
    );
    const picker = () => [...document.querySelectorAll('select')].find((one) => text(one).includes('No default profile'))!;
    await bed.until(() => expect(picker().value).toBe('p1'));
    choose(picker(), '');
    await bed.until(() => expect(puts(bed)).toEqual([{ controlledBy: 'llm', defaultConnectionProfileId: null }]));
  });

  it('Chat Defaults: no timestamps of their own is stored as null', async () => {
    const own = { ...DEFAULT_TIMESTAMP_CONFIG, mode: 'EVERY_MESSAGE' as const };
    const bed = await openPage(server({ defaultTimestampConfig: own }).routes, { initialSection: 'chat-defaults' });
    const modes = () => [...document.querySelectorAll<HTMLInputElement>('qt-timestamp-config-card input[type="radio"]')];
    await bed.until(() => expect(modes().find((one) => one.checked)?.value).toBe('EVERY_MESSAGE'));
    modes().find((one) => one.value === 'START_ONLY')!.click();
    await bed.until(() => expect(puts(bed).at(-1)).toEqual({ defaultTimestampConfig: { ...own, mode: 'START_ONLY' } }));
    modes().find((one) => one.value === 'NONE')!.click();
    await bed.until(() => expect(puts(bed).at(-1)).toEqual({ defaultTimestampConfig: null }));
  });

  it('Appearance: the Disguises are counted, and open on their own shelf', async () => {
    const shelf = { [`GET ${DETAIL}/disguises`]: { disguises: [{ id: 'd1', name: 'The Harbour Master' }] } };
    const bed = await openPage(server({}, shelf).routes, { initialSection: 'appearance' });
    await bed.until(() => expect(text(card('Disguises'))).toContain("1 disguise kept in Ada's own vault."));
    const open = vi.spyOn(TestBed.inject(DisguisesDialog), 'open').mockImplementation(() => undefined);
    button('Open disguises').click();
    expect(open).toHaveBeenCalledWith({ characterId: ID });
  });

  it('Appearance: the depiction guidelines want a vault to be kept in', async () => {
    const guidelines = { [`GET ${DETAIL}?action=depiction-guidelines`]: { content: 'Never without the hat.' } };
    const bed = await openPage(server({ characterDocumentMountPointId: null }, guidelines).routes, { initialSection: 'appearance' });
    await bed.until(() => expect(text(bed.element)).toContain('This character has no document vault yet, so depiction guidelines cannot be stored.'));
    clearBody();
    const kept = await openPage(server({ characterDocumentMountPointId: 'v1' }, guidelines).routes, { initialSection: 'appearance' });
    const editor = () => kept.element.querySelector('[role="textbox"][aria-label="Depiction Guidelines (the Ariel Clause)"]');
    await kept.until(() => expect(editor()?.textContent).toBe('Never without the hat.'));
  });

  describe('the header', () => {
    it('draws each group as the shared badge, linking to the group, with no native title', async () => {
      const bed = await openPage(
        server({ aliases: ['The Clerk'] }, {
          [`GET ${DETAIL}?action=stats`]: { stats: null, groups: [{ id: 'g1', name: 'The Regatta Set' }], vault: null },
        }).routes,
      );
      await bed.until(() => expect(document.querySelector('a[href="/aurora/groups/g1"]')).not.toBeNull());
      const badge = document.querySelector('a[href="/aurora/groups/g1"]')!;
      expect(text(badge)).toContain('The Regatta Set');
      expect(badge.hasAttribute('title')).toBe(false);
      expect(text(document.querySelector('.qt-character-tags'))).toContain('The Clerk');
    });

    it('a figure turns to where the thing lives', async () => {
      const stats = { memories: 1, conversations: 2, wardrobeItems: 0, photos: 0, scenarios: 3, knowledge: 4, core: 5, characterFiles: 6, characterFilesTotal: 9, inventory: null };
      const bed = await openPage(
        server({}, { [`GET ${DETAIL}?action=stats`]: { stats, groups: [], vault: { mountPointId: 's1', name: 'Ada’s vault' } } }).routes,
      );
      const figures = () => document.querySelector('.qt-character-stats')!;
      await bed.until(() => expect(text(figures())).toBe('1 memory | 2 conversations | 0 wardrobe items | 0 photos | 3 scenarios | 4 knowledge | 5 core | 6/9 character files'));
      expect([...figures().querySelectorAll('a')].map((one) => one.getAttribute('href'))).toEqual(['/scriptorium/s1', '/scriptorium/s1']);
      button('3 scenarios', figures()).click();
      await bed.until(() => expect(card('Scenarios')).toBeTruthy());
    });

    it('the star is the favourite, answered by the server', async () => {
      const bed = await openPage(server({}, { [`POST ${DETAIL}?action=favorite`]: { character: { isFavorite: true } } }).routes);
      button('Favorite').click();
      await bed.until(() => expect(button('Favorite').getAttribute('aria-pressed')).toBe('true'));
    });

    it('opens the Inventory over the character', async () => {
      const bed = await openPage(server().routes);
      const open = vi.spyOn(bed.fixture.debugElement.injector.get(InventoryDialog), 'open').mockReturnValue(undefined as never);
      ask(bed, 'inventory');
      expect(open).toHaveBeenCalledWith({ characterId: 'c1' });
    });

    it('opens the Wardrobe on them, to dress them and to make a portrait', async () => {
      const bed = await openPage(server().routes);
      const open = vi.spyOn(TestBed.inject(WardrobeDialog), 'open').mockImplementation(() => undefined);
      ask(bed, 'wardrobe');
      ask(bed, 'generate-portrait');
      expect(open.mock.calls).toEqual([[{ characterId: ID }], [{ characterId: ID }]]);
    });

    it('converts to an NPC and back', async () => {
      const bed = await openPage(server().routes);
      ask(bed, 'npc');
      await bed.until(() => expect(bed.toasts()).toEqual(['Converted to NPC']));
      expect(puts(bed)).toEqual([{ npc: true }]);
    });

    it('Back asks to leave', async () => {
      const bed = await openPage(server().routes);
      const back = vi.fn();
      bed.fixture.componentInstance.back.subscribe(back);
      button('← Back to Characters').click();
      expect(back).toHaveBeenCalledTimes(1);
    });
  });

  describe('the archive', () => {
    const RESTING = { archivedAt: '2026-02-01T00:00:00.000Z' };

    it('archives after its dialog, and the page becomes a record nothing can alter', async () => {
      const state = server();
      const bed = await openPage({
        ...state.routes,
        [`POST ${DETAIL}?action=archive`]: () => (state.rewrite(RESTING), { pruneComplete: true }),
      });
      expect(document.querySelector('fieldset[disabled]')).toBeNull();
      ask(bed, 'archive');
      await bed.until(() => expect(dialog()).not.toBeNull());
      expect(writes(bed)).toEqual([]);
      [...dialog()!.querySelectorAll('button')].find((one) => /^Archive/.test(text(one)))!.click();
      await bed.until(() => expect(bed.toasts()).toEqual(['Ada rests in the archive, bundle sealed and shelved.']));
      await bed.until(() => expect(text(bed.element)).toContain('Ada rests in the archive.'));
      expect(document.querySelector('fieldset[disabled]')!.contains(nameField())).toBe(true);
      expect(buttons('Start Chat')).toEqual([]);
      expect(buttons('Favorite')).toEqual([]);
    });

    it('rehydrates, says what was unpacked, and offers the bundle left behind', async () => {
      const state = server(RESTING);
      const bed = await openPage({
        ...state.routes,
        [`POST ${DETAIL}?action=rehydrate`]: () => (
          state.rewrite({ archivedAt: null }), { restored: { memories: 3, documents: 2, blobs: 1 }, archiveBundleFileId: 'f1' }
        ),
      });
      button('Rehydrate').click();
      await bed.until(() => expect(bed.toasts()).toEqual(['Ada is awake again — 3 memories, 2 papers and 1 photographs unpacked.']));
      await bed.until(() => expect(dialog()).not.toBeNull());
      expect(buttons('Start Chat')).toHaveLength(1);
    });
  });

  it('says what a rehydration left where it was', async () => {
    const state = server({ archivedAt: '2026-02-01T00:00:00.000Z' });
    const warning = 'Moved out while the character was archived, and not brought back: "Wardrobe/coat.md".';
    const bed = await openPage({
      ...state.routes,
      [`POST ${DETAIL}?action=rehydrate`]: () => (
        state.rewrite({ archivedAt: null }), { restored: { memories: 0, documents: 0, blobs: 0 }, archiveBundleFileId: 'f1', warnings: [warning] }
      ),
    });
    button('Rehydrate').click();
    await bed.until(() => expect(document.querySelector('[data-testid="rehydrate-warnings"]')?.textContent).toContain(warning));
    expect(dialog()!.textContent).not.toContain('fully unpacked');
  });

  it('Start Chat opens New Chat with the character, once by itself when the shelf’s Chat asked', async () => {
    const open = vi.spyOn(NewChatDialogs.prototype, 'openFrom').mockReturnValue(undefined);
    const bed = await openPage(server().routes, { openChat: true });
    expect(open.mock.calls).toEqual([[{ characterId: 'c1', characterName: 'Ada' }, 'tab-aurora']]);
    button('Start Chat').click();
    await settle(bed.fixture);
    expect(open).toHaveBeenCalledTimes(2);
    open.mockRestore();
  });

  it('opens the Atlas over the character, and counts its entries', async () => {
    const bed = await openPage(server({}, { 'GET /api/v1/characters/c1/atlas': { entries: [{ id: 'a1' }] } }).routes, { initialSection: 'appearance' });
    const open = vi.spyOn(bed.fixture.debugElement.injector.get(AtlasDialog), 'open').mockReturnValue(undefined as never);
    await bed.until(() => expect(text(card('The Atlas'))).toContain("1 entry in Ada's private atlas."));
    button('Open atlas').click();
    expect(open).toHaveBeenCalledWith({ characterId: 'c1' });
  });

  it('Chat Defaults: the image profile saves as chosen, and none is null', async () => {
    const bed = await openPage(
      server({ defaultImageProfileId: 'i1' }, {
        'GET /api/v1/image-profiles?sortByCharacter=c1': { profiles: [{ id: 'i1', name: 'The Easel', provider: 'OPENAI', modelName: 'm' }] },
      }).routes,
      { initialSection: 'chat-defaults' },
    );
    const picker = () => document.querySelector<HTMLSelectElement>('[aria-label="Image profile"]')!;
    await bed.until(() => expect(picker().value).toBe('i1'));
    choose(picker(), '');
    await bed.until(() => expect(puts(bed)).toEqual([{ defaultImageProfileId: null }]));
  });

  it('wears its dynamic background once that has loaded, and gives it to the workspace', async () => {
    const collage = '/api/v1/dynamic-backgrounds/image?seed=1';
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    });
    const status = { enabled: true, available: true, url: collage };
    const asked = (orientation: string) => `GET /api/v1/system/dynamic-backgrounds?scope=character&orientation=${orientation}&id=c1`;
    const bed = await openPage(
      server({}, {
        'GET /api/v1/settings/chat': { dynamicBackgrounds: { enabled: true, refreshMinutes: 10, allowUncensored: false } },
        [asked('landscape')]: status,
        [asked('portrait')]: status,
      }).routes,
    );
    const page = document.querySelector<HTMLElement>('.qt-character-page')!;
    await bed.until(() => expect(page.style.getPropertyValue('--story-background-url')).toBe(`url('${collage}')`));
    expect(bed.fixture.debugElement.injector.get(WorkspaceBackdropRegistry).entries()['tab-aurora']).toEqual({ url: collage, isSalon: false });
  });

  it('deletes after its dialog, and leaves', async () => {
    const bed = await openPage({
      ...server().routes,
      [`GET ${DETAIL}?action=cascade-preview`]: { exclusiveChats: [], totalExclusiveImageCount: 0, memoryCount: 0 },
      [`DELETE ${DETAIL}`]: { deletedChats: 0, deletedMemories: 0 },
    });
    const back = vi.fn();
    bed.fixture.componentInstance.back.subscribe(back);
    const invalidate = vi.spyOn(bed.client, 'invalidateQueries');
    ask(bed, 'delete');
    await bed.until(() => button('Delete character', dialog()!).click());
    await bed.until(() => expect(back).toHaveBeenCalledTimes(1));
    expect(bed.toasts()[0]).toMatch(/^Ada deleted/);
    expect(bed.client.getQueryData(queryKeys.characters.detail('c1'))).toBeUndefined();
    // The groups count their members again.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.groups.all });
  });

  it('a failure other than the vault’s keeps the plain message', async () => {
    const bed = await mountAurora(CharacterPage, { routes: { [`GET ${DETAIL}`]: refusal('Internal error', 500) }, inputs: { characterId: 'c1' } });
    await bed.until(() => expect(text(bed.element)).toContain('This character could not be loaded.'));
    expect(text(bed.element)).not.toContain('disarray');
  });
});
