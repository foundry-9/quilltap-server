import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { InventoryContainer } from '@/lib/inventory/container';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { InventoryBrowser, type InventoryBrowserEquip } from './inventory-browser';
import { BOW, KIT, LAMP, PROJECT, RING, SWORD, THINGS, inventoryFetch, thing } from './inventory-fixtures';
import { inventoryItemActions } from './inventory-item-actions';
import type { InventoryRowGive } from './inventory-item-row';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryBrowser],
  template: `
    <qt-inventory-browser
      [container]="container()"
      [items]="items()"
      [loading]="false"
      [actions]="actions"
      [showArchived]="false"
      [equip]="equip()"
      [give]="give()"
      (showArchivedChanged)="archived.push($event)"
    />
  `,
})
class Host {
  readonly container = signal<InventoryContainer | null>({ scope: 'character', id: 'c1' });
  readonly items = signal<ResolvedInventoryItem[]>(THINGS);
  readonly equip = signal<InventoryBrowserEquip | undefined>(undefined);
  readonly give = signal<InventoryRowGive | undefined>(undefined);
  readonly archived: boolean[] = [];
  readonly confirm = vi.fn(async () => true);
  readonly actions = inventoryItemActions({
    container: this.container,
    requestConfirmation: this.confirm,
    requestAlert: async () => undefined,
  });
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let element: HTMLElement;
let host: Host;
let server: ReturnType<typeof inventoryFetch>;

async function show(change: (host: Host) => void = () => {}, answers: Record<string, unknown> = {}) {
  server = inventoryFetch(answers);
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture, element } = mount(Host));
  host = fixture.componentInstance;
  change(host);
  await settle(fixture);
}

const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const rows = () => [...element.querySelectorAll<HTMLElement>('[data-testid="inventory-item-row"]')];
const row = (label: string) => rows().find((candidate) => candidate.textContent!.includes(label))!;
const menuOf = async (label: string) => {
  await click(row(label).querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
  return [...element.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
};
const labels = (items: HTMLElement[]) => items.map((item) => item.textContent);
const chips = (label: string) => [...row(label).querySelectorAll('.qt-badge')].map((chip) => chip.textContent);
const search = async (text: string) => {
  const box = element.querySelector<HTMLInputElement>('input[type="search"]')!;
  box.value = text;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
};

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('InventoryBrowser', () => {
  it('filters Items / Kits / Archetypes, and shows the glyph, never the picture', async () => {
    await show();
    expect(rows()).toHaveLength(3);
    expect(row('Excalibur').textContent).toContain('(sword)');
    expect(element.querySelectorAll('[data-testid="inventory-glyph-svg"]')).toHaveLength(1);
    expect(element.querySelector('[data-testid="inventory-glyph-emoji"]')!.textContent).toBe('💍');
    expect(element.querySelectorAll('[data-testid="inventory-glyph-default"]')).toHaveLength(1);
    expect(element.querySelector('[data-testid="inventory-picture"]')).toBeNull();
    expect(chips('signet ring')).toEqual(['Default']);

    await click(byText('Kits'));
    expect(byText('Kits').getAttribute('aria-selected')).toBe('true');
    expect(chips("ranger's loadout")).toEqual(['Kit · 2']);

    // The project archetype is borrowed: it sits behind its tier row.
    await click(byText('Archetypes'));
    await click(element.querySelector<HTMLElement>('[data-testid="inventory-tier-row"]')!);
    expect(chips('magic bow')).toEqual(['Archetype', 'Project: The Quest']);
  });

  it('puts starred objects first, sorts by name or newest, and stars from the row', async () => {
    const names = () => rows().map((candidate) => candidate.querySelector('.truncate')!.textContent!.trim());
    await show((host) =>
      host.items.set([
        thing('a', { name: 'anvil', createdAt: '2026-01-01T00:00:00.000Z' }),
        thing('b', { name: 'bell', createdAt: '2026-03-01T00:00:00.000Z' }),
        thing('c', { name: 'candle', createdAt: '2026-02-01T00:00:00.000Z', starred: true }),
      ]),
      { 'PUT /api/v1/characters/c1/inventory/b': { item: thing('b') } },
    );
    expect(names()).toEqual(['candle', 'anvil', 'bell']);
    const sort = element.querySelector<HTMLSelectElement>('select[aria-label="Sort the inventory"]')!;
    sort.value = 'newest';
    sort.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(names()).toEqual(['candle', 'bell', 'anvil']);
    const star = (label: string) => row(label).querySelector<HTMLElement>('[data-testid="inventory-star"]')!;
    expect(star('candle').getAttribute('aria-pressed')).toBe('true');
    await click(star('bell'));
    expect(server.writes().at(-1)).toMatchObject({ body: { starred: true } });
  });

  it('searches everywhere, and says which folder a hit is in', async () => {
    await show((h) => h.items.set([...THINGS, thing('axe', { folder: 'Weapons/Edged' })]));
    expect(rows().some((candidate) => candidate.textContent!.includes('axe'))).toBe(false);
    await search('AX');
    expect(rows()).toHaveLength(1);
    expect(row('axe').querySelector('[data-testid="inventory-folder-crumb"]')!.textContent).toBe('Weapons › Edged');
  });

  it('hides what is borrowed when Show shared is off, and asks for archived rows', async () => {
    await show((h) => h.items.set([...THINGS, thing('map', { origin: PROJECT })]));
    expect(element.querySelector('[data-testid="inventory-tier-row"]')).toBeTruthy();
    const [archived, shared] = [...element.querySelectorAll<HTMLInputElement>('.gap-x-4 input')];
    await click(shared);
    expect(element.querySelector('[data-testid="inventory-tier-row"]')).toBeNull();
    await click(archived);
    expect(host.archived).toEqual([true]);
  });

  it('a shared tier has no Show shared', async () => {
    await show((h) => h.container.set({ scope: 'general', id: null }));
    expect(element.querySelectorAll('.gap-x-4 input')).toHaveLength(1);
  });

  it('offers what an object allows', async () => {
    await show((h) =>
      h.items.set([
        SWORD,
        LAMP,
        thing('copy', { title: 'Heartseeker', parentId: 'bow', parentName: 'magic bow' }),
        thing('lost', { parentId: 'gone', parentMissing: true, archivedAt: '2026-01-01' }),
      ]),
    );
    expect(labels(await menuOf('Excalibur'))).toEqual([
      'Edit',
      'Move to folder…',
      'Move to another inventory…',
      'Archive',
      'Delete',
    ]);
    pressKey('Escape');
    await settle(fixture);
    expect(labels(await menuOf('lantern'))).toEqual([
      'Edit',
      'Duplicate',
      'Move to folder…',
      'Copy to folder…',
      'Move to another inventory…',
      'Copy to another inventory…',
      'Archive',
      'Delete',
    ]);
    pressKey('Escape');
    await settle(fixture);
    expect(chips('Heartseeker')).toEqual(['Instance of magic bow']);
    expect(labels(await menuOf('Heartseeker'))).toContain('Detach from archetype…');
    pressKey('Escape');
    await settle(fixture);
    expect(chips('lost')).toEqual(['Instance (archetype missing)', 'archived']);
    expect(row('lost').querySelector('[title="Its archetype could not be found"]')).toBeTruthy();
    expect(labels(await menuOf('lost'))).toContain('Restore');
  });

  it('opens the folder picker in the chosen mode, and files through it', async () => {
    await show(() => {}, {
      'GET /api/v1/characters/c1/inventory?action=folders': { folders: [{ path: 'Tools', name: 'Tools', itemCount: 0 }] },
      'POST /api/v1/characters/c1/inventory?action=copy-items': { items: [thing('lamp-2', { folder: 'Tools' })] },
    });
    await click((await menuOf('lantern')).find((item) => item.textContent === 'Copy to folder…')!);
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Copy "lantern" to a folder');
    const tools = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent!.includes('Tools'));
      expect(found).toBeTruthy();
      return found!;
    });
    await click(tools);
    await click(document.querySelector<HTMLElement>('.qt-dialog-footer .qt-button-primary')!);
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('A copy of "lantern" now sits in "Tools"'));
    expect(server.writes()[0].body).toEqual({ itemIds: ['lamp'], folder: 'Tools' });
    await settle(fixture);
    expect(document.querySelector('.qt-dialog-title')).toBeNull();
  });

  it('will not copy a selection that holds one of a kind', async () => {
    await show();
    await click(byText('Select'));
    const tick = (label: string) => click(row(label).querySelector<HTMLElement>('input')!);
    await tick('lantern');
    const copy = byText('Copy to folder…') as HTMLButtonElement;
    expect(copy.disabled).toBe(false);
    await tick('Excalibur');
    expect(copy.disabled).toBe(true);
    expect(copy.getAttribute('title')).toBe('Some of these objects cannot be copied');
    await click(byText('Move to folder…'));
    expect(host.actions.folderPicker()!.items.map((item) => item.id).sort()).toEqual(['lamp', 'sword']);
  });

  it('makes a folder where it is, and creates into it', async () => {
    await show(
      (h) => h.items.set([...THINGS, thing('axe', { folder: 'Weapons' })]),
      { 'POST /api/v1/characters/c1/inventory?action=create-folder': { folder: { path: 'Weapons/Edged', name: 'Edged' } } },
    );
    await click(byText('Weapons'));
    await click(byText('New folder'));
    const box = element.querySelector<HTMLInputElement>('[aria-label="New folder name"]')!;
    box.value = 'Edged';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    pressKey('Enter', box);
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('The folder "Edged" is ready for the stock'));
    expect(server.writes()[0].body).toEqual({ path: 'Weapons/Edged' });
    await click(byText('+ New Item'));
    expect(host.actions.editor()).toEqual({ kind: 'create', mode: 'item', folder: 'Weapons' });
    await click(byText('+ From archetype'));
    expect(host.actions.instantiateFor()).toEqual({
      destination: { container: { scope: 'character', id: 'c1' }, folder: 'Weapons' },
    });
  });

  it('with no container chosen, says so and creates nothing', async () => {
    await show((h) => h.container.set(null));
    expect(byText('Select an inventory to browse.')).toBeTruthy();
    expect((byText('+ New Item') as HTMLButtonElement).disabled).toBe(true);
  });

  describe('in a chat', () => {
    const equip = () => ({ carried: { equipped: [RING], kits: { kit: 'some' as const } }, equip: vi.fn(), unequip: vi.fn() });

    it('Equipped only, the Equipped chip and a kit’s state', async () => {
      const gestures = equip();
      await show((h) => h.equip.set(gestures));
      const only = [...element.querySelectorAll('label')].find((label) => label.textContent!.trim() === 'Equipped only')!;
      await click(only.querySelector('input')!);
      expect(rows()).toHaveLength(1);
      expect(chips('signet ring')).toEqual(['Equipped', 'Default']);
      await click(byText('Unequip'));
      expect(gestures.unequip).toHaveBeenCalledWith(RING);
      await click(byText('Kits'));
      expect(chips("ranger's loadout")).toEqual(['Kit · some']);
      await click((await menuOf("ranger's loadout")).find((item) => item.textContent === 'Unequip the kit')!);
      expect(gestures.unequip).toHaveBeenLastCalledWith(KIT);
    });

    it('never equips an archetype', async () => {
      await show((h) => {
        h.container.set({ scope: 'project', id: 'p1' });
        h.items.set([BOW]);
        h.equip.set(equip());
      });
      await click(byText('Archetypes'));
      expect(row('magic bow').textContent).not.toContain('Equip');
      expect(labels(await menuOf('magic bow'))).toContain('Instantiate…');
    });

    it('gives a character’s own single object to someone else seated', async () => {
      const give = vi.fn();
      await show((h) => {
        h.equip.set(equip());
        h.give.set({ recipients: [{ id: 'c2', name: 'Percival' }], give });
      });
      await click((await menuOf('lantern')).find((item) => item.textContent!.includes('Give to…'))!);
      await click(byText('Percival'));
      expect(give).toHaveBeenCalledWith(LAMP, { id: 'c2', name: 'Percival' });
      await click(byText('Kits'));
      expect(labels(await menuOf("ranger's loadout")).some((label) => label!.includes('Give to…'))).toBe(false);
    });
  });
});
