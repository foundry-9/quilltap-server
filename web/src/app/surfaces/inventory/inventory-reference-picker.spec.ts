import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { BOW, KIT, LAMP, inventoryFetch, thing } from './inventory-fixtures';
import { InventoryReferencePicker, ReferencePickerHeader } from './inventory-reference-picker';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryReferencePicker, ReferencePickerHeader],
  template: `
    <qt-inventory-reference-picker
      [vantage]="vantage()"
      [action]="action()"
      highlightId="lamp"
      [reference]="reference()"
      (referenceChanged)="reference.set($event)"
      (picked)="picks.push([$event.item.id, $event.reference])"
      (closed)="closed()"
    >
      <p qtReferencePickerHeader>whose</p>
    </qt-inventory-reference-picker>
  `,
})
class Host {
  readonly vantage = signal<WardrobeVantage>({ kind: 'character', characterId: 'c1' });
  readonly action = signal<'pick_up' | 'equip' | 'unequip'>('equip');
  readonly reference = signal<'label' | 'id'>('label');
  readonly picks: string[][] = [];
  readonly closed = vi.fn();
}

let fixture: ComponentFixture<Host>;
let server: ReturnType<typeof inventoryFetch>;
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="inventory-reference-picker-list"] button')];
const names = () => buttons().map((button) => button.querySelector('.break-words')!.textContent);

async function show(items: unknown[] = [BOW, LAMP, KIT, thing('old', { archivedAt: '2026-01-01' })], change: (host: Host) => void = () => {}) {
  server = inventoryFetch({ 'GET /api/v1/characters/c1/inventory': { items }, 'GET /api/v1/projects/p1/inventory': { items } });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  ({ fixture } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await vi.waitFor(() => expect(server.requests.length).toBeGreaterThan(0));
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('InventoryReferencePicker', () => {
  it('to equip, puts what can be equipped first and greys archetypes out', async () => {
    await show();
    await vi.waitFor(() => expect(names()).toEqual(['lantern', "ranger's loadout", 'magic bow']));
    expect(server.requests[0].url).toContain('shared=true');
    expect(server.requests[0].url).toContain('includeArchived=true');
    const [lamp, , bow] = buttons();
    expect(lamp.classList).toContain('qt-border-primary');
    expect(bow.disabled).toBe(true);
    expect(bow.title).toBe('An archetype is picked up, not equipped');
    expect([...bow.querySelectorAll('.qt-badge')].map((chip) => chip.textContent)).toEqual(['archetype', 'Project: The Quest']);
    lamp.click();
    expect(fixture.componentInstance.picks).toEqual([['lamp', 'label']]);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('puts a starred object first among those the gesture wants, and marks it', async () => {
    await show([BOW, LAMP, { ...KIT, starred: true }, { ...BOW, id: 'staff', name: 'oak staff', starred: true }]);
    await vi.waitFor(() => expect(buttons()).toHaveLength(4));
    expect(buttons().map((row) => row.querySelector('.break-words')!.textContent!.trim())).toEqual([
      "ranger's loadout",
      'lantern',
      'oak staff',
      'magic bow',
    ]);
    expect(buttons().map((row) => row.querySelector('[data-testid="star-mark"]') !== null)).toEqual([true, false, true, false]);
  });

  it('to pick up, wants archetypes, and writes the id when asked', async () => {
    await show(undefined, (host) => host.action.set('pick_up'));
    await vi.waitFor(() => expect(names()[0]).toBe('magic bow'));
    const form = document.querySelector<HTMLSelectElement>('[aria-label="Reference form"]')!;
    form.value = 'id';
    form.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    buttons()[0].click();
    expect(fixture.componentInstance.picks).toEqual([['bow', 'id']]);
  });

  it('finds by name, and shows archived objects when asked', async () => {
    await show();
    await vi.waitFor(() => expect(names()).toHaveLength(3));
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await settle(fixture);
    expect(names()).toContain('old');
    const box = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    box.value = 'LANT';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    expect(names()).toEqual(['lantern']);
  });

  it('asks for a vantage, and says when nothing is kept there', async () => {
    await show([]);
    await vi.waitFor(() => expect(byText('Nothing is kept here yet. Objects are added from the Inventory.')).toBeTruthy());
    fixture.componentInstance.vantage.set({ kind: 'none' });
    await settle(fixture);
    expect(byText('Choose whose inventory to browse above.')).toBeTruthy();
    expect(byText('whose')).toBeTruthy();
  });

  it('a shared shelf is read by itself', async () => {
    await show(undefined, (host) => host.vantage.set({ kind: 'container', container: { scope: 'project', id: 'p1' } }));
    const read = server.requests.find((request) => request.url.startsWith('/api/v1/projects/p1/inventory'))!;
    expect(read.url).not.toContain('shared');
  });
});
