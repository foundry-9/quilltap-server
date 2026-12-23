import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';

import { clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { composerHandlers } from './composer-handlers';
import { OutfitComposer } from './outfit-composer';
import { OutfitSlotsPreview } from './outfit-slots-preview';
import { BARE, BOOTS, HAT, PROJECT, RAMBLER, SHIRT, button, buttons, garment, person, shared } from './wardrobe-fixtures';

// Mirrors `components/wardrobe/__tests__/wardrobe-picker-rows.test.tsx` and the
// picker thumbnails of `wardrobe-item-images-ui.test.tsx`.

const LONG = 'A Travelling Cloak of Boiled Wool, Much Mended at the Hem';
const CLOAK = shared('cloak', LONG, PROJECT, { types: ['top', 'accessories'], imageFileId: 'f1' });

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutfitComposer],
  template: `<qt-outfit-composer [items]="items()" [pickableItems]="pickable()" [slots]="slots()" [handlers]="handlers" />`,
})
class Host {
  readonly items = signal<TierItem[]>([SHIRT, HAT, BOOTS, RAMBLER, CLOAK]);
  readonly pickable = signal<TierItem[] | undefined>(undefined);
  readonly slots = signal<EquippedSlots>(BARE);
  readonly refuse = vi.fn(() => false);
  readonly handlers = composerHandlers({
    itemsById: () => new Map(this.items().map((item) => [item.id, item])),
    apply: (gesture) => this.slots.update((slots) => gesture.mutate(slots)),
    refuse: this.refuse,
  });
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const { click, type } = person(() => fixture);
const slot = (at: number) => element.querySelectorAll<HTMLElement>('qt-equipped-slot-row')[at];
const add = (at: number) => slot(at).querySelector<HTMLButtonElement>('button[title^="Wear something"]')!;
const offered = (at: number) => [...slot(at).querySelectorAll('li .break-words')].map((title) => title.textContent);

async function show(change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
}

afterEach(() => clearBody());

describe('the outfit composer', () => {
  it('offers a slot the garments that cover it, each saying what it covers and where it hangs', async () => {
    await show();
    await click(add(0));
    expect(offered(0)).toEqual(['Linen Shirt', LONG]);
    const [shirt, cloak] = slot(0).querySelectorAll('li');
    expect(cloak.querySelector('.break-words')!.classList).not.toContain('truncate');
    expect(cloak.querySelector('.shrink-0')!.textContent).toBe('Top, Accessories · Project · Blackwood');
    expect(shirt.querySelector('.shrink-0')!.textContent).toBe('Top');
    expect(cloak.querySelector('img')!.style.width || cloak.querySelector('img')!.getAttribute('width')).toContain('28');
    expect(shirt.querySelector('img')).toBeNull();
    await type(slot(0).querySelector('input')!, 'nothing like it');
    expect(slot(0).textContent).toContain('No matching items.');
  });

  it('puts a garment on in every slot it covers, and takes it off one at a time', async () => {
    await show();
    await click(add(0));
    await click(slot(0).querySelector<HTMLElement>('li:last-child button')!);
    expect(fixture.componentInstance.slots()).toMatchObject({ top: ['cloak'], accessories: ['cloak'] });
    expect(slot(0).querySelector('input')).toBeNull();
    await click(button(`Remove ${LONG}`, slot(0)));
    expect(fixture.componentInstance.slots().top).toEqual([]);
    const cleared = buttons('Clear', element);
    await click(cleared[0]);
    expect(fixture.componentInstance.slots()).toEqual(BARE);
    expect(slot(0).textContent).toContain('Empty');
  });

  it('offers only what it is told may be picked, but names whatever is worn', async () => {
    await show((host) => {
      host.pickable.set([HAT]);
      host.slots.set({ ...BARE, top: ['shirt', 'lost'] });
    });
    expect(slot(0).textContent).toContain('Linen Shirt');
    expect(slot(0).textContent).toContain('unknown');
    await click(add(0));
    expect(offered(0)).toEqual([]);
    expect(element.querySelector('[aria-haspopup="listbox"]')).toBeNull();
  });

  it('shuts a picker on Escape without letting the dialog hear it, and on a click elsewhere', async () => {
    await show();
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    await click(add(0));
    pressKey('Escape', slot(0).querySelector('input')!);
    await settle(fixture);
    expect(slot(0).querySelector('input')).toBeNull();
    expect(outside).not.toHaveBeenCalled();
    document.removeEventListener('keydown', outside);
    await click(add(0));
    pressMouse(document.body);
    await settle(fixture);
    expect(slot(0).querySelector('input')).toBeNull();
  });

  it('wears a whole outfit from the pull-down, as its pieces', async () => {
    await show((host) => host.items.set([HAT, BOOTS, { ...RAMBLER, replace: true, origin: PROJECT, characterId: null }]));
    const pull = button('Wear an outfit…', element);
    await click(pull);
    const [option] = element.querySelectorAll<HTMLElement>('[role="option"]');
    expect(option.querySelector('.shrink-0')!.textContent).toBe('Footwear, Accessories · replaces · Project · Blackwood');
    await click(option);
    expect(fixture.componentInstance.slots()).toEqual({ ...BARE, accessories: ['hat'], footwear: ['boots'] });
    expect(pull.getAttribute('aria-expanded')).toBe('false');
  });

  it('shows an outfit worn as its own id as one card, to break apart or take off', async () => {
    const whole = { ...BARE, accessories: ['rambler'], footwear: ['rambler'] };
    const wide = garment('rambler', 'Country Rambler', { types: ['hair', 'accessories', 'footwear'], componentItemIds: ['hat', 'boots'] });
    await show((host) => {
      host.items.set([HAT, BOOTS, wide]);
      host.slots.set(whole);
    });
    expect(element.querySelector('qt-equipped-bundle-card')!.textContent).toContain('partially worn');
    fixture.componentInstance.items.set([HAT, BOOTS, RAMBLER]);
    await settle(fixture);
    const card = element.querySelector<HTMLElement>('qt-equipped-bundle-card')!;
    expect(card.textContent).toContain('Country Rambler');
    expect(card.textContent).not.toContain('partially worn');
    await click(button('Break apart', card));
    expect(fixture.componentInstance.slots()).toEqual({ ...BARE, accessories: ['hat'], footwear: ['boots'] });
    fixture.componentInstance.slots.set(whole);
    await settle(fixture);
    await click(button('Take off bundle', element));
    expect(fixture.componentInstance.slots()).toEqual(BARE);
  });

  it('puts nothing on that is refused', async () => {
    await show((host) => host.refuse.mockReturnValue(true));
    await click(add(0));
    await click(slot(0).querySelector<HTMLElement>('li button')!);
    expect(fixture.componentInstance.slots()).toEqual(BARE);
  });
});

describe('a decided outfit', () => {
  it('is laid out slot by slot, to look at only', async () => {
    @Component({
      changeDetection: ChangeDetectionStrategy.OnPush,
      imports: [OutfitSlotsPreview],
      template: `<qt-outfit-slots-preview [slots]="{ top: [{ id: 'a', title: 'Evening Set', isComposite: true }], bottom: [], footwear: [], accessories: [], hair: [] }" />`,
    })
    class Preview {}
    const { element: shown } = mount(Preview);
    const cards = [...shown.querySelectorAll('.qt-card')].map((card) => card.textContent!.replace(/\s+/g, ' ').trim());
    expect(cards[0]).toBe('TopEvening Set · set');
    expect(cards[1]).toBe('Bottomnothing');
    expect(shown.querySelector('button')).toBeNull();
  });
});
