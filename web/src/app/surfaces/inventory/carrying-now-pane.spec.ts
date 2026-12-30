import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { CarriedEntry } from '@/lib/inventory/browse';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { CarryingNowPane } from './carrying-now-pane';
import { RING, THINGS } from './inventory-fixtures';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CarryingNowPane],
  template: `
    <qt-carrying-now-pane
      characterName="Bertram"
      [carried]="carried()"
      [pool]="pool"
      [busy]="busy()"
      [picking]="picking()"
      (pickingChanged)="picking.set($event)"
      (equipChosen)="equip($event)"
      (unequipChosen)="unequip($event)"
      (resetChosen)="reset()"
    />
  `,
})
class Host {
  readonly pool = THINGS;
  readonly carried = signal<CarriedEntry>({ equipped: [RING], kits: { kit: 'some', gone: 'none' } });
  readonly busy = signal(false);
  readonly picking = signal(false);
  readonly equip = vi.fn();
  readonly unequip = vi.fn();
  readonly reset = vi.fn();
}

let fixture: ComponentFixture<Host>;
let host: Host;
const list = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`);
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};

beforeEach(async () => {
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  await settle(fixture);
});
afterEach(clearBody);

describe('CarryingNowPane', () => {
  it('lists what is carried and the kits in reach with their state', async () => {
    expect(byText('Carrying now · Bertram in this chat')).toBeTruthy();
    const carried = list('Carried objects')!;
    expect(carried.textContent).toContain('signet ring');
    expect(byText('silent', carried).getAttribute('title')).toBe('No description: the model is told nothing about it');
    await click(byText('Unequip', carried));
    expect(host.unequip).toHaveBeenCalledWith(['ring']);

    const kits = list('Kits')!;
    expect(kits.querySelectorAll('li')).toHaveLength(1);
    expect(byText('some', kits)).toBeTruthy();
    await click(byText('Equip', kits));
    expect(host.equip).toHaveBeenCalledWith(['kit']);
    host.carried.set({ equipped: [], kits: { kit: 'all' } });
    await settle(fixture);
    expect(kits.textContent).not.toContain('Equip ');
    expect(document.body.textContent).toContain('Empty-handed.');
  });

  it('Take up… offers single objects not already carried, with their pictures', async () => {
    await click(byText('Take up…'));
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Take up — Bertram');
    const options = () => [...list('Objects within reach')!.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options().map((option) => option.textContent!.trim())).toEqual(['Excalibur (sword)', 'lantern']);
    expect(options()[0].querySelector<HTMLImageElement>('[data-testid="inventory-picture"]')!.getAttribute('src')).toBe(
      '/api/v1/files/f1?action=thumbnail',
    );
    await click(byText('Cancel'));
    expect(list('Objects within reach')).toBeNull();
    await click(byText('Take up…'));
    await click(options()[1]);
    expect(host.equip).toHaveBeenCalledWith(['lamp']);
    expect(host.picking()).toBe(false);
  });

  it('Take up… lists starred objects first and marks them', async () => {
    const lamp = host.pool.find((item) => item.id === 'lamp')!;
    Object.assign(lamp, { starred: true });
    try {
      await click(byText('Take up…'));
      const options = [...list('Objects within reach')!.querySelectorAll<HTMLElement>('[role="option"]')];
      expect(options.map((option) => option.querySelector('.truncate')!.textContent!.trim())).toEqual(['lantern', 'Excalibur (sword)']);
      expect(options.map((option) => option.querySelector('[data-testid="star-mark"]') !== null)).toEqual([true, false]);
    } finally {
      delete (lamp as { starred?: boolean }).starred;
    }
  });

  it('resets, and holds still while busy', async () => {
    await click(byText('Reset to defaults'));
    expect(host.reset).toHaveBeenCalledTimes(1);
    host.busy.set(true);
    await settle(fixture);
    expect([...document.querySelectorAll('button')].every((button) => button.disabled)).toBe(true);
  });
});
