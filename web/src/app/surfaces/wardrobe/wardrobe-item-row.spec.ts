import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';

import { clearBody, mount, settle } from '../../testing/dom';
import { BOOTS, GENERAL, HAT, PROJECT, RAMBLER, SHIRT, button, buttons, garment, person, shared } from './wardrobe-fixtures';
import { WardrobeItemRow, type WardrobeRowActions, type WardrobeRowWear } from './wardrobe-item-row';


const ownOnly = (item: WardrobeItem) => Boolean(item.characterId);

const actions = {
  toggleDefault: vi.fn(),
  toggleStarred: vi.fn(),
  edit: vi.fn(),
  duplicate: vi.fn(),
  transfer: vi.fn(),
  remove: vi.fn(),
  toFolder: vi.fn(),
  toggleArchived: vi.fn(),
  generateImage: vi.fn(),
  changePronounGuidance: vi.fn(),
  openImage: vi.fn(),
} satisfies WardrobeRowActions;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WardrobeItemRow],
  template: `
    <qt-wardrobe-item-row
      [item]="item()"
      [allItems]="allItems()"
      [canManage]="canManage()"
      [actions]="actions()"
      [wear]="wear()"
      [generatingImageIds]="drawing()"
      [selection]="selection()"
      [folderCrumb]="crumb()"
    />
  `,
})
class Host {
  readonly item = signal<TierItem>(SHIRT);
  readonly allItems = signal<TierItem[]>([SHIRT, HAT, BOOTS, RAMBLER]);
  readonly canManage = signal<(item: WardrobeItem) => boolean>(ownOnly);
  readonly actions = signal<WardrobeRowActions>(actions);
  readonly wear = signal<WardrobeRowWear | undefined>(undefined);
  readonly drawing = signal<ReadonlySet<string>>(new Set());
  readonly selection = signal<{ selected: boolean; toggle: () => void } | undefined>(undefined);
  readonly crumb = signal<string | null>(null);
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const { click } = person(() => fixture);

async function show(item: TierItem, change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  fixture.componentInstance.item.set(item);
  change(fixture.componentInstance);
  await settle(fixture);
}
const openMenu = () => click(button('More actions', element));
const entries = () =>
  [...document.querySelectorAll<HTMLButtonElement>(':is([role="menuitem"], [role="menuitemcheckbox"])')];
const entry = (key: string) => document.querySelector<HTMLButtonElement>(`[data-action="${key}"]`);
const wearLine = () => element.querySelector('[data-testid="wardrobe-wear-line"]')!.textContent;

afterEach(() => {
  clearBody();
  vi.clearAllMocks();
});

describe('a wardrobe row', () => {
  it('names the wardrobe a borrowed garment came from, and no other', async () => {
    await show(shared('cape', 'Cape', PROJECT));
    const chip = element.querySelector('.qt-badge-wardrobe-shared')!;
    expect(chip.textContent).toBe('Project · Blackwood');
    expect(chip.getAttribute('title')).toBe('Borrowed from Project · Blackwood');
    fixture.componentInstance.item.set(shared('scarf', 'Scarf', GENERAL));
    await settle(fixture);
    expect(element.querySelector('.qt-badge-wardrobe-shared')!.textContent).toContain('Quilltap General');
    fixture.componentInstance.item.set(SHIRT);
    await settle(fixture);
    expect(element.querySelector('.qt-badge-wardrobe-shared')).toBeNull();
    // A shared wardrobe's own view: every row is that wardrobe's own.
    fixture.componentInstance.item.set(shared('cape', 'Cape', PROJECT));
    fixture.componentInstance.canManage.set(() => true);
    await settle(fixture);
    expect(element.querySelector('.qt-badge-wardrobe-shared')).toBeNull();
  });

  it('stars a row it may manage, and only marks a borrowed one', async () => {
    const star = () => element.querySelector<HTMLElement>('[data-testid="wardrobe-star"]');
    await show(SHIRT);
    expect(star()!.tagName).toBe('BUTTON');
    expect(star()!.getAttribute('aria-pressed')).toBe('false');
    click(star()!);
    expect(actions.toggleStarred).toHaveBeenCalledWith(SHIRT);
    fixture.componentInstance.item.set({ ...SHIRT, starred: true } as TierItem);
    await settle(fixture);
    expect(star()!.getAttribute('aria-pressed')).toBe('true');
    // A borrowed row: no star to turn, and a mark only when it is starred.
    fixture.componentInstance.item.set(shared('cape', 'Cape', PROJECT));
    await settle(fixture);
    expect(star()).toBeNull();
    fixture.componentInstance.item.set({ ...shared('cape', 'Cape', PROJECT), starred: true } as TierItem);
    await settle(fixture);
    expect(star()!.tagName).toBe('SPAN');
    expect(star()!.textContent).toContain('Starred');
  });

  it('says how it has been worn, what suits it and where a search found it', async () => {
    await show(garment('a', 'Coat', { appropriateness: 'formal', pronounGuidance: ['she'] }), (host) =>
      host.crumb.set('Formal › Evening'),
    );
    expect(wearLine()).toBe('Never worn');
    expect(element.textContent).toContain('formal');
    expect(element.querySelector('[data-testid="wardrobe-pronoun-guidance"]')!.textContent).toContain('For She/Her');
    expect(element.querySelector('[data-testid="wardrobe-folder-crumb"]')!.textContent).toBe('Formal › Evening');
    fixture.componentInstance.item.set({
      ...SHIRT,
      wear: { wearCount: 3, lastWornAt: '2026-10-01T00:00:00.000Z' },
    } as TierItem);
    await settle(fixture);
    expect(wearLine()).toMatch(/^Worn 3× · last /);
  });

  it('offers a manageable row everything, and a borrowed one only the cross-wardrobe pair', async () => {
    await show(SHIRT);
    await openMenu();
    expect(entries().map((item) => item.dataset['action'])).toEqual([
      'edit',
      'generate-image',
      'default',
      'pronoun-guidance',
      'duplicate',
      'archive',
      'move-to-folder',
      'copy-to-folder',
      'transfer-move',
      'transfer-copy',
      'delete',
    ]);
    await click(entry('transfer-copy')!);
    expect(actions.transfer).toHaveBeenCalledWith(SHIRT, 'copy');

    fixture.componentInstance.item.set(shared('cape', 'Cape', PROJECT));
    await settle(fixture);
    await openMenu();
    expect(entries().map((item) => item.dataset['action'])).toEqual(['transfer-move', 'transfer-copy']);
  });

  it('archives, and restores what is archived', async () => {
    await show(SHIRT);
    expect(element.textContent).not.toContain('archived');
    await openMenu();
    expect(entry('archive')!.textContent).toContain('Archive');
    await click(entry('archive')!);
    expect(actions.toggleArchived).toHaveBeenCalledWith(SHIRT);
    fixture.componentInstance.item.set({ ...SHIRT, archivedAt: '2026-10-01' });
    await settle(fixture);
    expect(element.querySelector('.qt-badge-secondary')!.textContent).toBe('archived');
    await openMenu();
    expect(entry('archive')!.textContent).toContain('Restore from archive');
  });

  it('leaves out what the surface gives no handler for', async () => {
    const { toggleArchived: _a, toFolder: _f, generateImage: _g, changePronounGuidance: _p, openImage: _o, ...few } = actions;
    await show({ ...SHIRT, imageFileId: 'f1' }, (host) => host.actions.set(few));
    await openMenu();
    expect(entries().map((item) => item.dataset['action'])).toEqual([
      'edit',
      'default',
      'duplicate',
      'transfer-move',
      'transfer-copy',
      'delete',
    ]);
    expect(element.querySelector('img')!.closest('button')).toBeNull();
  });

  it('shows its picture, opens it, and is busy while one is being drawn', async () => {
    const pictured = { ...SHIRT, imageFileId: 'f1' };
    await show(pictured, (host) => host.drawing.set(new Set(['shirt'])));
    await click(button('View the picture of Linen Shirt', element));
    expect(actions.openImage).toHaveBeenCalledWith(pictured);
    await openMenu();
    expect(entry('generate-image')!.disabled).toBe(true);
    expect(entry('generate-image')!.textContent).toContain('Generating image…');
    fixture.componentInstance.item.set(SHIRT);
    await settle(fixture);
    expect(element.querySelector('img')).toBeNull();
  });

  describe('its pronoun guidance menu', () => {
    const openGuidance = async () => {
      await openMenu();
      await click(entry('pronoun-guidance')!);
    };

    it('ticks what the item has; Everyone is ticked, and disabled, only without guidance', async () => {
      await show(SHIRT);
      await openGuidance();
      expect(entry('pronouns-everyone')!.getAttribute('aria-checked')).toBe('true');
      expect(entry('pronouns-everyone')!.disabled).toBe(true);
      expect(entry('pronouns-she')!.getAttribute('aria-checked')).toBe('false');
      await click(entry('pronouns-she')!);
      expect(actions.changePronounGuidance).toHaveBeenLastCalledWith(SHIRT, { op: 'add', subject: 'she' });

      const guided = garment('gown', 'Gown', { pronounGuidance: ['she'] });
      fixture.componentInstance.item.set(guided);
      await settle(fixture);
      await openGuidance();
      expect(entry('pronouns-she')!.getAttribute('aria-checked')).toBe('true');
      await click(entry('pronouns-she')!);
      expect(actions.changePronounGuidance).toHaveBeenLastCalledWith(guided, { op: 'remove', subject: 'she' });
      await openGuidance();
      await click(entry('pronouns-everyone')!);
      expect(actions.changePronounGuidance).toHaveBeenLastCalledWith(guided, { op: 'clear' });
    });
  });

  describe('when someone is being dressed', () => {
    const wear = { equipLabel: 'Wear', addAction: 'layer' as const, equip: vi.fn(), addToSlot: vi.fn() };

    it('wears it, or layers it onto its one slot', async () => {
      await show(SHIRT, (host) => host.wear.set(wear));
      await click(button('Wear', element));
      expect(wear.equip).toHaveBeenCalledWith(SHIRT);
      await click(button('Layer onto top', element));
      expect(wear.addToSlot).toHaveBeenCalledWith(SHIRT, 'top');
    });

    it('asks which slot when it covers several', async () => {
      await show(RAMBLER, (host) => host.wear.set({ ...wear, addAction: 'add' }));
      await click(button('Add to a slot', element));
      expect(entries().map((item) => item.dataset['action'])).toEqual(['slot-accessories', 'slot-footwear']);
      await click(entry('slot-footwear')!);
      expect(wear.addToSlot).toHaveBeenCalledWith(RAMBLER, 'footwear');
    });

    it('goes quiet in select mode, with a checkbox only where the row is manageable', async () => {
      const toggle = vi.fn();
      await show(SHIRT, (host) => {
        host.wear.set(wear);
        host.selection.set({ selected: false, toggle });
      });
      expect(button('Wear', element).disabled).toBe(true);
      expect(button('More actions', element).disabled).toBe(true);
      await click(element.querySelector<HTMLElement>('[aria-label="Select Linen Shirt"]')!);
      expect(toggle).toHaveBeenCalledWith(SHIRT);
      fixture.componentInstance.item.set(shared('cape', 'Cape', PROJECT));
      await settle(fixture);
      expect(element.querySelector('[aria-label="Select Cape"]')).toBeNull();
    });
  });

  it('opens an outfit to its pieces, which are not dressed, filed or archived from there', async () => {
    await show(RAMBLER, (host) =>
      host.wear.set({ equipLabel: 'Wear', addAction: 'layer', equip: vi.fn(), addToSlot: vi.fn() }),
    );
    expect(element.textContent).toContain('· bundle');
    await click(button('Expand components', element));
    const pieces = [...element.querySelectorAll<HTMLElement>('qt-wardrobe-item-row qt-wardrobe-item-row')];
    expect(pieces.map((piece) => piece.querySelector('[title]')!.textContent)).toEqual(['Straw Hat', 'Walking Boots']);
    expect(buttons('Wear', pieces[0])).toHaveLength(0);
    await click(button('More actions', pieces[0]));
    expect(entry('edit')).toBeTruthy();
    expect(entry('pronoun-guidance')).toBeTruthy();
    expect(entry('archive')).toBeNull();
    expect(entry('move-to-folder')).toBeNull();

    fixture.componentInstance.allItems.set([]);
    await settle(fixture);
    expect(element.textContent).toContain('Components missing from this wardrobe.');
  });
});
