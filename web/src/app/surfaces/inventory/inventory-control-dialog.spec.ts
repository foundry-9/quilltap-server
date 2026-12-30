import { TestBed } from '@angular/core/testing';
import { ChangeDetectionStrategy, Component, signal, type WritableSignal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { WorkspaceTab } from '@/lib/workspace/types';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { InventoryPanel, InventoryView } from './inventory-control-dialog';
import { InventoryDialog } from './inventory-dialog';
import { BOW, LAMP, RING, THINGS, inventoryFetch, refusal, thing } from './inventory-fixtures';

const CHAT = '/api/v1/chats/chat1';
const LISTS = {
  'GET /api/v1/characters': {
    characters: [
      { id: 'c2', name: 'Percival' },
      { id: 'c1', name: 'Bertram' },
    ],
  },
  'GET /api/v1/projects': { projects: [{ id: 'p1', name: 'The Quest' }] },
  'GET /api/v1/groups': { groups: [] },
  'GET /api/v1/characters/c1/inventory': { items: THINGS },
  'GET /api/v1/projects/p1/inventory': { items: [BOW] },
  'GET /api/v1/characters/c1/inventory?action=folders': { folders: [] },
  'GET /api/v1/projects/p1/inventory?action=folders': { folders: [] },
  [`GET ${CHAT}?action=inventory`]: {
    inventory: { c1: { equipped: [RING], kits: { kit: 'some' } }, c2: { equipped: [], kits: {} }, unknown: { equipped: [], kits: {} } },
    projectId: 'p1',
  },
};

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p>the workspace</p>` })
class Shell {}

const toasts = { success: vi.fn(), error: vi.fn() };
const dialogs = { confirm: vi.fn(async () => true), alert: vi.fn(async () => undefined) };
let server: ReturnType<typeof inventoryFetch>;
let queryClient: QueryClient;

function configure(answers: Record<string, unknown> = {}, providers: Parameters<typeof configureQueryTestBed>[1] = []) {
  server = inventoryFetch({ ...LISTS, ...answers });
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient, [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: dialogs },
    ...providers,
  ]);
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="inventory-item-row"]')];
const row = (label: string) => rows().find((candidate) => candidate.textContent!.includes(label))!;
const reads = (address: string) => server.requests.filter((request) => request.method === 'GET' && request.url.startsWith(address));

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the Inventory dialog', () => {
  let fixture: ComponentFixture<Shell>;
  let dialog: InventoryDialog;

  async function open(context?: Parameters<InventoryDialog['open']>[0], answers: Record<string, unknown> = {}) {
    configure(answers);
    ({ fixture } = mount(Shell));
    dialog = TestBed.inject(InventoryDialog);
    dialog.open(context);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="inventory-folder-bar"]')).toBeTruthy();
      expect(document.body.textContent).not.toContain('Loading…');
    });
    await settle(fixture);
  }
  const click = async (target: HTMLElement) => {
    target.click();
    await settle(fixture);
  };

  it('opens on the first character, reading the whole reachable pool, and closes', async () => {
    await open();
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Inventory');
    expect(document.querySelector('h1')).toBeNull();
    expect(document.querySelector('select')!.value).toBe('character:c1');
    expect(reads('/api/v1/characters/c1/inventory?').some((request) => request.url.includes('shared=true'))).toBe(true);
    expect(document.querySelector('[data-testid="inventory-carrying-now"]')).toBeNull();
    expect(row('lantern').textContent).not.toContain('Equip');
    await click(byText('Done'));
    expect(dialog.isOpen()).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('starts afresh on another thing, and is mounted once', async () => {
    await open();
    dialog.open({ projectId: 'p1' });
    await settle(fixture);
    await vi.waitFor(() => expect(document.querySelector('select')!.value).toBe('project:p1'));
    expect(document.querySelectorAll('qt-inventory-control-dialog')).toHaveLength(1);
  });

  it('does not close under its editor', async () => {
    await open();
    await click(byText('+ New Item'));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    pressKey('Escape', document.querySelectorAll('[role="dialog"]')[1]);
    await settle(fixture);
    expect([...document.querySelectorAll('.qt-dialog-title')].map((title) => title.textContent)).toEqual(['Inventory']);
    expect(dialog.isOpen()).toBe(true);
  });

  describe('from a chat', () => {
    const IN_CHAT = { characterId: 'c1', chatId: 'chat1' };

    it('shows what is carried, and reads the pool with the chat’s project', async () => {
      await open(IN_CHAT);
      await vi.waitFor(() => expect(document.querySelector('[aria-label="Carried objects"]')!.textContent).toContain('signet ring'));
      await vi.waitFor(() => expect(reads('/api/v1/characters/c1/inventory?').some((r) => r.url.includes('projectId=p1'))).toBe(true));
      expect(byText('Carrying now · Bertram in this chat')).toBeTruthy();
    });

    it('equips, and says what a kit left behind', async () => {
      await open(IN_CHAT, { [`POST ${CHAT}?action=inventory-equip`]: { skipped: [{ reason: 'cap' }] } });
      await click(byText('Equip', row('lantern')));
      expect(server.writes()[0].body).toEqual({ characterId: 'c1', ids: [LAMP.id] });
      await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Done — 1 kit member could not be carried and stayed behind'));
    });

    it('over the cap, warns; any other refusal is a toast', async () => {
      await open(IN_CHAT, {
        [`POST ${CHAT}?action=inventory-equip`]: () => refusal('over', 'CAP_EXCEEDED', { itemName: 'lantern', cap: 1 }),
        [`POST ${CHAT}?action=inventory-unequip`]: () => refusal('No such object', 'NOT_FOUND', {}, 404),
      });
      await click(byText('Equip', row('lantern')));
      await vi.waitFor(() =>
        expect(dialogs.alert).toHaveBeenCalledWith(
          '"lantern" can be carried at most 1 at a time — set one down before taking up another.',
          ['Understood'],
        ),
      );
      await vi.waitFor(() => expect(byText('Unequip', document.querySelector('[aria-label="Carried objects"]')!)).toBeTruthy());
      await click(byText('Unequip', document.querySelector('[aria-label="Carried objects"]')!));
      await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('No such object'));
    });

    it('hands an object to someone else seated whose name is known', async () => {
      await open(IN_CHAT, { [`POST ${CHAT}?action=inventory-give`]: {} });
      await vi.waitFor(() => expect(document.querySelector('[aria-label="Carried objects"]')).toBeTruthy());
      await click(row('lantern').querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
      await click(document.querySelector<HTMLElement>('[data-action="give"]')!);
      expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['‹ Back', 'Percival']);
      await click(document.querySelector<HTMLElement>('[data-action="give-c2"]')!);
      expect(server.writes()[0].body).toEqual({ characterId: 'c1', itemId: 'lamp', toCharacterId: 'c2' });
      await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Bertram has handed lantern to Percival'));
    });

    it('starts over only when told to', async () => {
      await open(IN_CHAT, { [`POST ${CHAT}?action=inventory-reset-defaults`]: {} });
      dialogs.confirm.mockResolvedValueOnce(false);
      await click(byText('Reset to defaults'));
      expect(server.writes()).toEqual([]);
      await click(byText('Reset to defaults'));
      await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Bertram is carrying their defaults again'));
      expect(server.writes()[0].body).toEqual({ characterId: 'c1' });
      expect(dialogs.confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Start over', tone: 'danger' }));
    });
  });

  it('moves an object to another inventory', async () => {
    await open(undefined, { 'POST /api/v1/inventory?action=move-to-tier': { item: LAMP } });
    await click(row('lantern').querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
    await click(byText('Move to another inventory…'));
    expect([...document.querySelectorAll('.qt-dialog-title')].at(-1)!.textContent).toBe('Move "lantern" to another inventory');
    const target = document.querySelector<HTMLSelectElement>('#inventory-transfer-target')!;
    target.value = 'character:c2';
    target.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    await click(byText('Move'));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"lantern" has changed hands'));
    expect(server.writes()[0].body).toEqual({
      itemId: 'lamp',
      from: { scope: 'character', id: 'c1' },
      to: { scope: 'character', id: 'c2' },
    });
  });

  it('makes an object from an archetype within reach', async () => {
    await open(undefined, {
      'GET /api/v1/characters/c1/inventory?action=archetypes': { items: [BOW] },
      'POST /api/v1/characters/c1/inventory?action=instantiate': { item: thing('new', { name: 'magic bow' }) },
    });
    await click(byText('+ From archetype'));
    await vi.waitFor(() => expect(document.querySelector('[aria-label="Archetypes"] [role="option"]')).toBeTruthy());
    expect((byText('Instantiate') as HTMLButtonElement).disabled).toBe(true);
    await click(document.querySelector<HTMLElement>('[aria-label="Archetypes"] [role="option"]')!);
    await click(byText('Instantiate'));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('"magic bow" is made from its archetype'));
    expect(server.writes()[0].body).toEqual({ archetypeId: 'bow' });
  });

  it('places a project’s archetype through its project', async () => {
    await open({ projectId: 'p1' }, { 'POST /api/v1/characters/c2/inventory?action=instantiate': { item: BOW } });
    await click(byText('Archetypes'));
    await click(row('magic bow').querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
    await click(byText('Instantiate…'));
    expect([...document.querySelectorAll('.qt-dialog-title')].at(-1)!.textContent).toBe('Instantiate "magic bow"');
    const target = document.querySelector<HTMLSelectElement>('#inventory-instantiate-target')!;
    target.value = 'character:c2';
    target.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    await click(byText('Instantiate'));
    await vi.waitFor(() => expect(server.writes()[0]?.body).toEqual({ archetypeId: 'bow', projectId: 'p1' }));
  });
});

describe('the Inventory as a tab', () => {
  let visible: WritableSignal<boolean>;

  async function show(payload?: WorkspaceTab['payload']) {
    visible = signal(true);
    const tab = signal<WorkspaceTab>({ id: 't1', kind: 'inventory', payload, title: 'Inventory', icon: 'inventory' } as WorkspaceTab);
    configure({}, [{ provide: WorkspaceTabRef, useValue: { id: 't1', tab, visible } }]);
    const { fixture } = mount(InventoryView);
    await settle(fixture);
    return fixture;
  }

  it('is bare, on what the tab was opened with, with no chat’s controls', async () => {
    await show({ projectId: 'p1' });
    await vi.waitFor(() => expect(document.querySelector('select')!.value).toBe('project:p1'));
    expect(document.querySelector('.qt-inventory-tab')).toBeTruthy();
    expect([...document.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual(['Inventory']);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('reads again when its tab is come back to', async () => {
    const fixture = await show();
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    visible.set(false);
    await settle(fixture);
    expect(invalidate).not.toHaveBeenCalled();
    visible.set(true);
    await settle(fixture);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.all });
  });
});

describe('the Inventory on a card', () => {
  @Component({
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [InventoryPanel],
    template: `<qt-inventory-panel [container]="{ scope: 'project', id: 'p1' }" projectId="p1" />`,
  })
  class Card {}

  it('is pinned to its tier, and grows with its list', async () => {
    configure();
    const { fixture } = mount(Card);
    await settle(fixture);
    await vi.waitFor(() => expect(reads('/api/v1/projects/p1/inventory').length).toBeGreaterThan(0));
    expect(document.querySelector('qt-container-select')).toBeNull();
    expect(document.querySelector('h1')).toBeNull();
    expect(document.querySelector('.pb-12')!.classList).not.toContain('overflow-y-auto');
  });
});
