import { TestBed } from '@angular/core/testing';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';
import type { WardrobeItemType } from '@/lib/schemas/wardrobe.types';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { ReferencePickerHeader } from '../inventory/inventory-reference-picker';
import { WardrobeDialog } from './wardrobe-dialog';
import { GENERAL, button, field, garment, person, shared, wardrobeFetch } from './wardrobe-fixtures';
import { WardrobeReferencePicker, type WardrobeReferenceForm } from './wardrobe-reference-picker';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReferencePickerHeader, WardrobeReferencePicker],
  template: `
    <qt-wardrobe-reference-picker
      [vantage]="vantage()"
      characterName="Imogen"
      [action]="action()"
      [slot]="slot()"
      highlightId="shirt"
      [reference]="reference()"
      (referenceChanged)="reference.set($event)"
      (picked)="picks.push([$event.item.id, $event.reference])"
      (closed)="closed()"
    >
      <p qtReferencePickerHeader>choose a wardrobe</p>
    </qt-wardrobe-reference-picker>
  `,
})
class Host {
  readonly vantage = signal<WardrobeVantage>({ kind: 'character', characterId: 'c1' });
  readonly action = signal<'wear' | 'take_off' | undefined>(undefined);
  readonly slot = signal<WardrobeItemType | null>(null);
  readonly reference = signal<WardrobeReferenceForm>('title');
  readonly picks: string[][] = [];
  readonly closed = vi.fn();
}

const SHIRT = garment('shirt', 'Linen Shirt', { isDefault: true });
const DRESS = garment('dress', 'Sundress', { types: ['bottom', 'top'] });
const BOOTS = shared('boots', 'Riding Boots', GENERAL, { types: ['footwear'] });
const COAT = garment('coat', 'Old Coat', { archivedAt: '2026-01-01' });
const PARTY = garment('party', 'Garden Party', { types: ['top', 'footwear'], componentItemIds: ['dress', 'boots', 'lost'] });

let fixture: ComponentFixture<Host>;
let server: ReturnType<typeof wardrobeFetch>;
const { click, type } = person(() => fixture);
const options = () =>
  [...document.querySelectorAll('[data-testid="wardrobe-reference-option"]')].map((option) => option.getAttribute('aria-label'));

async function show(change: (host: Host) => void = () => {}, items = [BOOTS, SHIRT, DRESS, COAT, PARTY]) {
  server = wardrobeFetch({ 'GET /api/v1/characters/c1/wardrobe': { wardrobeItems: items } });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  ({ fixture } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the wardrobe reference picker', () => {
  it('sets outfits apart from garments, each under its first slot', async () => {
    await show();
    expect(options()).toEqual(['Pick Garden Party', 'Pick Linen Shirt', 'Pick Sundress', 'Pick Riding Boots']);
    const garments = document.querySelector('section[aria-label="Garments"]')!;
    expect([...garments.querySelectorAll('h4')].map((heading) => heading.textContent)).toEqual(['Tops', 'Footwear']);
    expect(garments.textContent).toContain('Shared · Quilltap General');
    expect(garments.textContent).toContain('Reach: everyone');
    expect(garments.textContent).toContain("Imogen's own");
    expect(document.querySelector('[aria-current="true"]')!.getAttribute('aria-label')).toBe('Pick Linen Shirt');
    expect(server.requests[0].url).toContain('includeArchived=true');
  });

  it('lists starred outfits and garments first in their sections, and marks them', async () => {
    const VEST = garment('vest', 'Velvet Vest', { starred: true });
    const BALL = garment('ball', 'Winter Ball', { types: ['top'], componentItemIds: ['dress'], starred: true });
    await show(() => {}, [BOOTS, SHIRT, DRESS, COAT, PARTY, VEST, BALL]);
    expect(options()).toEqual([
      'Pick Winter Ball',
      'Pick Garden Party',
      'Pick Velvet Vest',
      'Pick Linen Shirt',
      'Pick Sundress',
      'Pick Riding Boots',
    ]);
    expect(document.querySelectorAll('[data-testid="star-mark"]')).toHaveLength(2);
  });

  it('opens an outfit to what it is made of, the missing piece too', async () => {
    await show();
    await click(button('Show what Garden Party is made of'));
    expect([...document.querySelectorAll('ul[aria-label="Garden Party components"] li')].map((line) => line.textContent)).toEqual([
      'Sundress — Bottom, Top',
      'Riding Boots — Footwear',
      'a piece no longer in reach',
    ]);
    await click(button('Hide what Garden Party is made of'));
    expect(document.querySelector('ul[aria-label="Garden Party components"]')).toBeNull();
  });

  it('narrows by title and by the slot the gesture names', async () => {
    await show((host) => host.slot.set('footwear'));
    expect(options()).toEqual(['Pick Garden Party', 'Pick Riding Boots']);
    await click(field('Covers Footwear only'));
    expect(options()).toHaveLength(4);
    await type(field('Search the wardrobe'), 'BOOT');
    expect(options()).toEqual(['Pick Riding Boots']);
    await type(field('Search the wardrobe'), 'nothing');
    expect(document.body.textContent).toContain('Nothing here answers to that.');
  });

  it('shows what is archived when something is to come off', async () => {
    await show((host) => host.action.set('take_off'));
    expect(options()).toContain('Pick Old Coat');
    await click(field('Show archived'));
    expect(options()).not.toContain('Pick Old Coat');
  });

  it('hands back the pick, by title or by id', async () => {
    await show();
    await click(button('Pick Sundress'));
    expect(document.body.textContent).not.toContain('An id names this exact garment');
    await click(field('id'));
    expect(document.body.textContent).toContain('An id names this exact garment and no other');
    await click(button('Pick Sundress'));
    expect(fixture.componentInstance.picks).toEqual([
      ['dress', 'title'],
      ['dress', 'id'],
    ]);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(2);
  });

  it('only asks whose wardrobe when none is chosen', async () => {
    await show((host) => host.vantage.set({ kind: 'none' }));
    expect(document.body.textContent).toContain('choose a wardrobe');
    expect(document.querySelector('input[type="search"]')).toBeNull();
  });

  it('sends the author to an empty wardrobe', async () => {
    await show(undefined, []);
    expect(document.body.textContent).toContain('Nothing hangs here yet. Items are added from the Wardrobe.');
    const open = vi.spyOn(TestBed.inject(WardrobeDialog), 'open').mockImplementation(() => {});
    await click(button('Open the Wardrobe'));
    expect(open).toHaveBeenCalledWith({ characterId: 'c1' });
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });
});
