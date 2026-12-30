import { TestBed } from '@angular/core/testing';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { WorkspaceTab } from '@/lib/workspace/types';

import { clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { WardrobeView } from './wardrobe-control-dialog';
import { WardrobeDialog } from './wardrobe-dialog';
import { BOOTS, HAT, RAMBLER, SHIRT, WORN, button, buttons, garment, person, wardrobeFetch } from './wardrobe-fixtures';

// Holds the whole of the in-chat Wardrobe; the browser run of it is
// `web/e2e/l13/in-a-chat.spec.ts`.

const CHAT = '/api/v1/chats/chat1';
const RETIRED = garment('old', 'Old Shawl', { archivedAt: '2026-01-01' });
const ITEMS = [SHIRT, HAT, BOOTS, RAMBLER];
const LISTS = {
  'GET /api/v1/characters': {
    characters: [
      { id: 'c2', name: 'Percival' },
      { id: 'c1', name: 'Cosima', avatarUrl: '/avatar.webp' },
    ],
  },
  'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'Blackwood' }] },
  'GET /api/v1/characters/c1/wardrobe': { wardrobeItems: ITEMS },
  'GET /api/v1/characters/c1/wardrobe?action=folders': { folders: [] },
  'GET /api/v1/characters/c1/wardrobe?action=instructions': { instructions: null },
  [`GET ${CHAT}?action=outfit`]: { equippedOutfit: { c1: WORN } },
  [`GET ${CHAT}?action=wardrobe-history&characterId=c1`]: {
    currentIndex: 1,
    entries: [0, 1].map((index) => ({
      index,
      at: '2026-10-16T10:00:00.000Z',
      changedBy: 'the operator',
      isCurrent: index === 1,
      summary: `Outfit ${index}`,
      slots: { ...WORN, top: [], footwear: index === 0 ? [{ itemId: 'boots', title: 'Walking Boots', archived: false, missing: false }] : [] },
    })),
  },
  [`POST ${CHAT}?action=equip`]: { equippedSlots: WORN },
  [`POST ${CHAT}?action=wardrobe-rollback`]: { restoredIndex: 0, skipped: [] },
};

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p>the workspace</p>` })
class Shell {}

const toasts = { success: vi.fn(), error: vi.fn(), dismiss: vi.fn(), warning: vi.fn() };
const dialogs = { confirm: vi.fn(async () => true), alert: vi.fn(async () => undefined) };
let server: ReturnType<typeof wardrobeFetch>;
let queryClient: QueryClient;

function configure(answers: Record<string, unknown> = {}, providers: Parameters<typeof configureQueryTestBed>[1] = []) {
  server = wardrobeFetch({ ...LISTS, ...answers });
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
    ...providers,
  ]);
}
const rows = () => [...document.querySelectorAll<HTMLElement>('qt-wardrobe-item-row')];
const row = (title: string) => rows().find((candidate) => candidate.textContent!.includes(title))!;
/** The composer's slots, in order: Top, Bottom, Footwear, Accessories, Hair. */
const slot = (at: number) => document.querySelectorAll<HTMLElement>('qt-equipped-slot-row')[at].textContent!;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the Wardrobe dialog', () => {
  let fixture: ComponentFixture<Shell>;
  let dialog: WardrobeDialog;
  const { click } = person(() => fixture);

  async function open(context?: Parameters<WardrobeDialog['open']>[0], answers: Record<string, unknown> = {}) {
    configure(answers);
    ({ fixture } = mount(Shell));
    dialog = TestBed.inject(WardrobeDialog);
    dialog.open(context);
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    await settle(fixture);
  }

  it('opens on the first character, with the Outfit Builder and nothing of a chat’s', async () => {
    await open();
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Wardrobe');
    expect(document.querySelector('h1')).toBeNull();
    expect(document.querySelector('select')!.value).toBe('character:c1');
    expect(document.querySelector('img[src="/avatar.webp"]')).toBeTruthy();
    expect(server.requests.some(({ url }) => url.startsWith('/api/v1/characters/c1/wardrobe?') && url.includes('shared=true'))).toBe(true);
    expect(buttons('History')).toHaveLength(0);
    expect(document.querySelector('[title^="Replace what the character is wearing"]')).toBeNull();
    expect(buttons('Try on', row('Straw Hat'))).toHaveLength(1);
    await click(button('Done'));
    expect(dialog.isOpen()).toBe(false);
  });

  it('dresses the builder from the rows, and saves what it holds as an outfit', async () => {
    await open();
    await click(button('Try on', row('Straw Hat')));
    expect(slot(3)).toContain('Straw Hat');
    await click(button('Save as outfit'));
    expect([...document.querySelectorAll('.qt-dialog-title')].at(-1)!.textContent).toBe('New Wardrobe Item');
    expect(button('Outfit bundle').getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('qt-wardrobe-component-picker')!.textContent).toContain('Straw Hat');
    // Typed over by nobody yet: Escape closes the editor and leaves the Wardrobe open.
    pressKey('Escape', document.querySelectorAll('[role="dialog"]')[1]);
    await settle(fixture);
    expect(dialog.isOpen()).toBe(true);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it('starts the builder without a default outfit whose pieces are all archived', async () => {
    const worn = { ...SHIRT, isDefault: true };
    const outfit = { ...RAMBLER, isDefault: true };
    const retired = [HAT, BOOTS].map((item) => ({ ...item, archivedAt: '2026-01-01' }));
    await open(undefined, {
      'GET /api/v1/characters/c1/wardrobe': ({ url }: { url: string }) => ({
        wardrobeItems: url.includes('includeArchived=true') ? [worn, outfit, ...retired] : [worn, outfit],
      }),
    });
    await vi.waitFor(() => expect(slot(0)).toContain('Linen Shirt'));
    expect(slot(2)).toContain('Empty');
    expect(slot(3)).toContain('Empty');
    expect(document.querySelector('qt-outfit-composer qt-equipped-bundle-card')).toBeNull();
  });

  it("keeps to the pronouns the character's record gives", async () => {
    const tie = garment('tie', 'Necktie', { pronounGuidance: ['he'] });
    await open(undefined, {
      'GET /api/v1/characters/c1/wardrobe': { wardrobeItems: [...ITEMS, tie] },
      'GET /api/v1/characters/c1': { character: { id: 'c1', name: 'Cosima', pronouns: { subject: 'she', object: 'her', possessive: 'her' } } },
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain('(1 hidden)'));
    expect(server.requests.filter(({ url }) => url === '/api/v1/characters/c1')).toHaveLength(1);
    expect(row('Necktie')).toBeUndefined();
  });

  it('browses a shared wardrobe without the builder', async () => {
    await open(undefined, { 'GET /api/v1/projects/p1/wardrobe': { wardrobeItems: [garment('cape', 'Cape', { characterId: null })] } });
    const select = document.querySelector('select')!;
    select.value = 'project:p1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(row('Cape')).toBeTruthy());
    await settle(fixture);
    expect(buttons('Outfit Builder')).toHaveLength(0);
    expect(buttons('Try on')).toHaveLength(0);
    expect(buttons('Import from image')).toHaveLength(0);
    expect(buttons('Polish portrait cues')).toHaveLength(1);
  });

  describe('from a chat', () => {
    const IN_CHAT = { characterId: 'c1', chatId: 'chat1' };
    const equipped = () => server.writes().map(({ url, body }) => [url.split('=')[1], body]);
    /** Open while the worn outfit is still on its way: nothing is ever stable, so each step is waited for. */
    const openUnread = async (worn: () => unknown) => {
      configure({ [`GET ${CHAT}?action=outfit`]: worn });
      ({ fixture } = mount(Shell));
      dialog = TestBed.inject(WardrobeDialog);
      dialog.open(IN_CHAT);
      await vi.waitFor(() => expect(row('Straw Hat')).toBeTruthy());
      button('Wear', row('Straw Hat')).click();
      await vi.waitFor(() => expect(slot(3)).toContain('Straw Hat'));
      expect(slot(0)).toContain('Empty');
    };
    /** The builder's own Try on, not a row's. */
    const tryOnButton = () =>
      document.querySelector<HTMLButtonElement>('[title^="Replace what the character is wearing"]')!;
    /** An equip route that answers nothing until released. */
    const heldEquip = () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      return { release, answers: { [`POST ${CHAT}?action=equip`]: async () => (await held, { equippedSlots: WORN }) } };
    };
    const openInChat = async (answers: Record<string, unknown> = {}) => {
      await open(IN_CHAT, answers);
      await vi.waitFor(() => expect(slot(0)).toContain('Linen Shirt'));
      await settle(fixture);
    };

    it('stages what is worn, and puts it on once, at Done', async () => {
      await openInChat();
      expect(button('Live outfit · Cosima in this chat').getAttribute('aria-pressed')).toBe('true');
      await click(button('Wear', row('Straw Hat')));
      await click(button('Wear', row('Walking Boots')));
      expect(slot(3)).toContain('Straw Hat');
      expect(server.writes()).toEqual([]);
      await click(button('Done'));
      await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
      expect(equipped()).toEqual([
        ['equip', { characterId: 'c1', mode: 'set_all', slots: { ...WORN, accessories: ['hat'], footwear: ['boots'] } }],
      ]);
    });

    it('sends an outfit’s claim beside its pieces', async () => {
      await openInChat();
      await click(button('Outfits'));
      await click(button('Wear', row('Country Rambler')));
      await click(button('Done'));
      await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
      expect(equipped()[0][1]).toEqual({
        characterId: 'c1',
        mode: 'set_all',
        slots: { ...WORN, accessories: ['hat'], footwear: ['boots'] },
        wornBundleIds: ['rambler'],
      });
    });

    it('sends nothing when nothing was changed', async () => {
      await openInChat();
      await click(button('Done'));
      await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
      expect(server.writes()).toEqual([]);
    });

    it('stays open when the change is refused', async () => {
      await openInChat({ [`POST ${CHAT}?action=equip`]: () => new Response('{"error":"The dresser is locked"}', { status: 409 }) });
      await click(button('Wear', row('Straw Hat')));
      await click(button('Done'));
      await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The dresser is locked'));
      expect(dialog.isOpen()).toBe(true);
    });

    it('replays a Wear clicked before the worn outfit arrived (bug 61)', async () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await openUnread(async () => (await held, { equippedOutfit: { c1: WORN } }));
      release();
      await vi.waitFor(() => expect(slot(0)).toContain('Linen Shirt'));
      expect(slot(3)).toContain('Straw Hat');
      await click(button('Done'));
      await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
      expect(equipped()[0][1]).toMatchObject({ slots: { ...WORN, accessories: ['hat'] } });
    });

    it('waits at Done for the worn outfit, and saves onto it without asking', async () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await openUnread(async () => (await held, { equippedOutfit: { c1: WORN } }));
      button('Done').click();
      await new Promise((resolve) => setTimeout(resolve));
      expect(dialog.isOpen()).toBe(true);
      release();
      await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
      expect(dialogs.confirm).not.toHaveBeenCalled();
      expect(equipped()[0][1]).toMatchObject({ slots: { ...WORN, accessories: ['hat'] } });
    });

    it('asks before closing on an edit it cannot save', async () => {
      await openUnread(() => new Response('{"error":"No word"}', { status: 500 }));
      dialogs.confirm.mockResolvedValueOnce(false);
      button('Done').click();
      await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
      // The answer is acted on before anyone could click again.
      await new Promise((resolve) => setTimeout(resolve));
      expect(dialog.isOpen()).toBe(true);
      button('Done').click();
      await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
      expect(server.writes()).toEqual([]);
    });

    it('will not put on what is archived', async () => {
      await openInChat({ 'GET /api/v1/characters/c1/wardrobe': { wardrobeItems: [...ITEMS, RETIRED] } });
      await click(button('Wear', row('Old Shawl')));
      expect(toasts.error).toHaveBeenCalledTimes(1);
      expect(slot(0)).not.toContain('Old Shawl');
    });

    it('stages an earlier outfit from the History, and returns to it at Done', async () => {
      await openInChat();
      await click(button('History'));
      await vi.waitFor(() => expect(buttons('Wear again')).toHaveLength(1));
      await click(button('Wear again'));
      expect(document.body.textContent).toContain('Staged — on at Done');
      await click(button('Live outfit · Cosima in this chat'));
      expect(slot(0)).toContain('Empty');
      expect(slot(2)).toContain('Walking Boots');
      await click(button('Done'));
      await vi.waitFor(() => expect(equipped()).toEqual([['wardrobe-rollback', { characterId: 'c1', index: 0 }]]));
    });

    it('tries the builder’s composition on, and closes', async () => {
      await openInChat();
      await click(button('Outfit Builder'));
      expect(slot(0)).toContain('Linen Shirt');
      await click(button('Outfits'));
      await click(button('Try on', row('Country Rambler')));
      await click(buttons('Try on').at(-1)!);
      await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
      expect(equipped()[0][1]).toMatchObject({ slots: { ...WORN, accessories: ['hat'], footwear: ['boots'] }, wornBundleIds: ['rambler'] });
    });

    describe('trying on with changes staged', () => {
      const BOTH = {
        'GET /api/v1/characters/c2/wardrobe': { wardrobeItems: ITEMS },
        [`GET ${CHAT}?action=outfit`]: { equippedOutfit: { c1: WORN, c2: WORN } },
      };
      const composeBoots = async () => {
        await click(button('Outfit Builder'));
        await click(button('Try on', row('Walking Boots')));
      };
      const tryOnBoots = async () => {
        await composeBoots();
        await click(tryOnButton());
      };
      /** A hat staged for Cosima, then the wardrobe turned to Percival. */
      const stageThenTurn = async () => {
        await click(button('Wear', row('Straw Hat')));
        const select = document.querySelector('select')!;
        select.value = 'character:c2';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await vi.waitFor(() => expect(row('Walking Boots')).toBeTruthy());
        await settle(fixture);
        await vi.waitFor(() => expect(slot(0)).toContain('Linen Shirt'));
      };

      it('puts on what is staged for the others too', async () => {
        await openInChat(BOTH);
        await stageThenTurn();
        await tryOnBoots();
        await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
        expect(equipped()).toEqual([
          ['equip', { characterId: 'c2', mode: 'set_all', slots: { ...WORN, footwear: ['boots'] } }],
          ['equip', { characterId: 'c1', mode: 'set_all', slots: { ...WORN, accessories: ['hat'] } }],
        ]);
      });

      it('is not undone by what was staged for the same character', async () => {
        await openInChat();
        await click(button('Wear', row('Straw Hat')));
        await tryOnBoots();
        await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
        expect(equipped()).toEqual([
          ['equip', { characterId: 'c1', mode: 'set_all', slots: { ...WORN, footwear: ['boots'] } }],
        ]);
      });

      it('stays open when another’s change is refused', async () => {
        await openInChat({
          ...BOTH,
          [`POST ${CHAT}?action=equip`]: ({ body }: { body?: unknown }) =>
            (body as { characterId: string }).characterId === 'c1'
              ? new Response('{"error":"The dresser is locked"}', { status: 409 })
              : { equippedSlots: WORN },
        });
        await stageThenTurn();
        await tryOnBoots();
        await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The dresser is locked'));
        expect(dialog.isOpen()).toBe(true);
      });

      it('throws nothing away when the try-on itself is refused', async () => {
        await openInChat({ [`POST ${CHAT}?action=equip`]: () => new Response('{"error":"The dresser is locked"}', { status: 409 }) });
        await click(button('Wear', row('Straw Hat')));
        await tryOnBoots();
        await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The dresser is locked'));
        expect(dialog.isOpen()).toBe(true);
        await click(button('Live outfit · Cosima in this chat'));
        expect(slot(3)).toContain('Straw Hat');
      });

      it('sends each outfit once, however often Try on and Done are clicked (#1048)', async () => {
        const { release, answers } = heldEquip();
        await openInChat({ ...BOTH, ...answers });
        await stageThenTurn();
        await composeBoots();
        // The second click lands before the button has been redrawn.
        tryOnButton().click();
        tryOnButton().click();
        await vi.waitFor(() => expect(tryOnButton().disabled).toBe(true));
        tryOnButton().click();
        button('Done').click();
        await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
        expect(dialog.isOpen()).toBe(true);
        release();
        await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
        await settle(fixture);
        expect(equipped()).toEqual([
          ['equip', { characterId: 'c2', mode: 'set_all', slots: { ...WORN, footwear: ['boots'] } }],
          ['equip', { characterId: 'c1', mode: 'set_all', slots: { ...WORN, accessories: ['hat'] } }],
        ]);
      });

      it('can be tried again after a refusal', async () => {
        let refusals = 1;
        await openInChat({
          [`POST ${CHAT}?action=equip`]: () =>
            refusals-- > 0 ? new Response('{"error":"The dresser is locked"}', { status: 409 }) : { equippedSlots: WORN },
        });
        await tryOnBoots();
        await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The dresser is locked'));
        await vi.waitFor(() => expect(tryOnButton().disabled).toBe(false));
        await click(tryOnButton());
        await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
        expect(server.writes()).toHaveLength(2);
      });
    });

    it('sends what is staged once when Done is clicked twice (#1048)', async () => {
      const { release, answers } = heldEquip();
      await openInChat(answers);
      await click(button('Wear', row('Straw Hat')));
      button('Done').click();
      button('Done').click();
      await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
      release();
      await vi.waitFor(() => expect(dialog.isOpen()).toBe(false));
      await settle(fixture);
      expect(server.writes()).toHaveLength(1);
    });

    it('resets the builder from its menu, asking first', async () => {
      await openInChat();
      await click(button('Outfit Builder'));
      await click(button('Reset…'));
      expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent!.trim())).toEqual([
        'Reset to worn',
        'Reset to defaults',
        'Clear all',
      ]);
      await click(document.querySelector<HTMLElement>('[data-action="clear-all"]')!);
      await vi.waitFor(() => expect(slot(0)).toContain('Empty'));
      expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Replace outfit' }));
    });

    it('starts afresh on another character', async () => {
      await openInChat();
      await click(button('Wear', row('Straw Hat')));
      dialog.open({ characterId: 'c2', chatId: 'chat1' });
      await vi.waitFor(() => expect(document.querySelector('select')!.value).toBe('character:c2'));
      await settle(fixture);
      expect(document.querySelectorAll('qt-wardrobe-control')).toHaveLength(1);
      expect(slot(3)).toContain('Empty');
    });
  });

  it('is not closed by a press in what it opened', async () => {
    await open();
    await click(button('Import from image'));
    pressMouse(document.querySelectorAll('[role="dialog"]')[1]);
    await settle(fixture);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    await click(button('Cancel', document.querySelectorAll('[role="dialog"]')[1]));
    expect(dialog.isOpen()).toBe(true);
  });

  it('moves an item to another wardrobe from where it hangs', async () => {
    await open(undefined, { 'POST /api/v1/wardrobe?action=move-to-tier': {} });
    await click(button('More actions', row('Straw Hat')));
    await click(document.querySelector<HTMLElement>('[data-action="transfer-move"]')!);
    const select = document.querySelector<HTMLSelectElement>('#wardrobe-transfer-destination')!;
    expect(select.value).toBe('general:');
    expect([...select.options].map((option) => option.value)).not.toContain('character:c1');
    await click(button('Move item'));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Moved "Straw Hat"'));
    expect(server.writes()[0].body).toEqual({
      itemId: 'hat',
      sourceCharacterId: 'c1',
      sourceProjectId: null,
      source: { scope: 'character', id: 'c1' },
      destination: { scope: 'general' },
    });
  });

  it('copies an outfit with what is said of its pieces', async () => {
    await open(undefined, { 'POST /api/v1/wardrobe?action=copy-to-tier': {} });
    await click(button('Outfits'));
    await click(button('More actions', row('Country Rambler')));
    await click(document.querySelector<HTMLElement>('[data-action="transfer-copy"]')!);
    expect(document.body.textContent).toContain('This outfit bundles 2 components');
    await click(button('Copy item'));
    await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].body).toMatchObject({ itemId: 'rambler', components: 'copy' });
  });
});

describe('the Wardrobe as a tab', () => {
  it('is bare, on what the tab was opened with, and reads again when come back to', async () => {
    const visible = signal(true);
    const tab = signal<WorkspaceTab>({ id: 't1', kind: 'wardrobe', payload: { characterId: 'c2' }, title: 'Wardrobe', icon: 'wardrobe' } as WorkspaceTab);
    configure({}, [{ provide: WorkspaceTabRef, useValue: { id: 't1', tab, visible } }]);
    const { fixture } = mount(WardrobeView);
    await settle(fixture);
    await vi.waitFor(() => expect(document.querySelector('select')?.value).toBe('character:c2'));
    expect(document.querySelector('.qt-wardrobe-tab')).toBeTruthy();
    expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual(['Wardrobe']);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    visible.set(false);
    await settle(fixture);
    expect(invalidate).not.toHaveBeenCalled();
    visible.set(true);
    await settle(fixture);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.wardrobe.lists });
  });
});
