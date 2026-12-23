import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { clearBody, mount, settle } from '../../testing/dom';
import { KIT, LAMP, RING, SWORD, thing } from './inventory-fixtures';
import { InventoryGlyph, InventoryPicture } from './inventory-glyph';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryGlyph, InventoryPicture],
  template: `
    <qt-inventory-glyph [item]="item()" [size]="size()" [fallback]="fallback()" />
    <qt-inventory-picture [item]="item()" [size]="28" />
  `,
})
class Host {
  readonly item = signal<ResolvedInventoryItem>(LAMP);
  readonly size = signal<'sm' | 'md'>('md');
  readonly fallback = signal<'icon' | 'abbreviation'>('icon');
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const glyph = () => element.querySelector('qt-inventory-glyph [data-testid]')!;

async function show(item: ResolvedInventoryItem, change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  fixture.componentInstance.item.set(item);
  change(fixture.componentInstance);
  await settle(fixture);
}
afterEach(clearBody);

describe('InventoryGlyph', () => {
  it.each([
    [SWORD, 'inventory-glyph-svg'],
    [RING, 'inventory-glyph-emoji'],
    [LAMP, 'inventory-glyph-default'],
  ])('draws the SVG, else the emoji, else a default', async (item, testId) => {
    await show(item);
    expect(glyph().getAttribute('data-testid')).toBe(testId);
  });

  it('a kit’s default is its own', async () => {
    await show(KIT, (host) => host.size.set('sm'));
    expect(glyph().querySelector('.qt-icon')!.getAttribute('data-icon')).toBe('layers');
    expect(glyph().classList).toContain('w-5');
  });

  it.each([
    ['Pocket Watch', 'PW'],
    ['lantern', 'LA'],
    ['…', '?'],
  ])('abbreviates %s', async (name, letters) => {
    await show(thing('x', { name }), (host) => host.fallback.set('abbreviation'));
    expect(glyph().textContent).toBe(letters);
  });
});

describe('InventoryPicture', () => {
  it('shows the picture, named, at its size, else the glyph in a square', async () => {
    await show(SWORD);
    const img = element.querySelector<HTMLImageElement>('qt-inventory-picture img[data-testid="inventory-picture"]')!;
    expect(img.alt).toBe('Picture of Excalibur');
    expect(img.style.width).toBe('28px');
    fixture.componentInstance.item.set(LAMP);
    await settle(fixture);
    expect(element.querySelector('[data-testid="inventory-picture"]')).toBeNull();
    expect(element.querySelector('qt-inventory-picture [data-testid="inventory-glyph-default"]')).toBeTruthy();
  });
});
