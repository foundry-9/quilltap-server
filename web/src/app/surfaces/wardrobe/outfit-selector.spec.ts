import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { OutfitSelectionMode } from '@/lib/schemas/wardrobe.types';
import type { OutfitSelection, PreviousOutfitSummary } from '@/lib/ui/wardrobe/outfit-selection';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { OutfitSelector, type OutfitSelectorCharacter } from './outfit-selector';
import { BARE, BOOTS, HAT, RAMBLER, SHIRT, WORN, button, field, person, wardrobeFetch } from './wardrobe-fixtures';


const ALICE = { id: 'c1', name: 'Alice' };

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OutfitSelector],
  template: `
    <qt-outfit-selector
      [characters]="cast()"
      [defaultModes]="modes()"
      [sourceChatId]="source()"
      [previousOutfitSummary]="previous()"
      projectId="p1"
      (selectionsChanged)="reports.push($event)"
    />
  `,
})
class Host {
  readonly cast = signal<OutfitSelectorCharacter[]>([ALICE]);
  readonly modes = signal<Record<string, OutfitSelectionMode> | null>(null);
  readonly source = signal<string | null>(null);
  readonly previous = signal<PreviousOutfitSummary | null>(null);
  readonly reports: OutfitSelection[][] = [];
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
let server: ReturnType<typeof wardrobeFetch>;
const { click } = person(() => fixture);
const chosen = () =>
  [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((radio) => radio.checked).map((radio) => radio.value);
const report = () => fixture.componentInstance.reports.at(-1);

async function show(change: (host: Host) => void, items = [SHIRT, HAT], archived: typeof items = []) {
  server = wardrobeFetch({
    'GET /api/v1/characters/c1/wardrobe': ({ url }: { url: string }) => ({
      wardrobeItems: url.includes('includeArchived=true') ? [...items, ...archived] : items,
    }),
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the starting outfit', () => {
  it('opens on the server’s mode, and reports nothing until it is changed', async () => {
    await show((host) => host.modes.set({ c1: 'llm_choose' }));
    expect(chosen()).toEqual(['llm_choose']);
    expect(report()).toEqual([]);
    fixture.componentInstance.modes.set({ c1: 'none' });
    await settle(fixture);
    expect(chosen()).toEqual(['none']);
    expect(element.textContent).toContain('Character will start undressed');
    await click(field('Use defaults', element));
    expect(report()).toEqual([{ characterId: 'c1', mode: 'default' }]);
  });

  it('shows Compose for a seat with no defaults to use, without reporting it', async () => {
    await show((host) => host.modes.set({ c1: 'default' }));
    expect(chosen()).toEqual(['manual']);
    expect(element.querySelector('qt-outfit-composer')).toBeTruthy();
    expect(report()).toEqual([]);
    clearBody();
    await show((host) => host.modes.set({ c1: 'default' }), [{ ...SHIRT, isDefault: true }]);
    expect(chosen()).toEqual(['default']);
  });

  describe('with a default outfit whose pieces are all archived', () => {
    const OUTFIT = { ...RAMBLER, isDefault: true };
    const RETIRED = [HAT, BOOTS].map((item) => ({ ...item, archivedAt: '2026-01-01' }));

    it('shows Compose, as for a seat with no defaults', async () => {
      await show((host) => host.modes.set({ c1: 'default' }), [SHIRT, OUTFIT], RETIRED);
      await vi.waitFor(() => expect(chosen()).toEqual(['manual']));
      expect(report()).toEqual([]);
    });

    it('composes without it, and offers none of its pieces', async () => {
      await show((host) => host.modes.set({ c1: 'none' }), [{ ...SHIRT, isDefault: true }, OUTFIT], RETIRED);
      await click(field('Compose outfit', element));
      await vi.waitFor(() => expect(report()).toMatchObject([{ mode: 'manual', slots: WORN, wornBundleIds: [] }]));
      await settle(fixture);
      expect(element.textContent).not.toContain('Straw Hat');
      expect(element.textContent).not.toContain('Walking Boots');
    });
  });

  it('composes from the defaults, and reports each change', async () => {
    await show((host) => host.modes.set({ c1: 'none' }), [{ ...SHIRT, isDefault: true }, HAT]);
    await click(field('Compose outfit', element));
    await vi.waitFor(() => expect(report()).toMatchObject([{ mode: 'manual', slots: WORN }]));
    await settle(fixture);
    expect(server.requests.some(({ url }) => url.includes('/wardrobe?') && url.includes('projectId=p1'))).toBe(true);
    await click(button('Clear all', element));
    expect(report()).toEqual([{ characterId: 'c1', mode: 'manual', slots: BARE }]);
    await click(field('Start undressed', element));
    expect(report()).toEqual([{ characterId: 'c1', mode: 'none' }]);
  });

  it('offers the last conversation’s outfit where there is one to carry on', async () => {
    await show((host) => {
      host.source.set('chat0');
      host.previous.set({ c1: { top: [{ id: 'shirt', title: 'Linen Shirt' }] } } as unknown as PreviousOutfitSummary);
    });
    expect(chosen()).toEqual(['previous_chat']);
    expect(element.textContent).toContain('Top: Linen Shirt');
    fixture.componentInstance.previous.set({ c1: {} } as unknown as PreviousOutfitSummary);
    await settle(fixture);
    expect(element.textContent).toContain('Nothing equipped at the end of the source chat — defaults will be used.');
  });

  it('names and folds each seat of a larger cast, and forgets one who leaves', async () => {
    await show((host) => {
      host.cast.set([ALICE, { id: 'me', name: 'Me', isUserControlled: true }]);
      host.modes.set({ c1: 'none', me: 'none' });
    });
    const [alice, me] = element.querySelectorAll<HTMLElement>('qt-character-outfit-section');
    expect(alice.textContent).toContain('Undressed');
    expect(alice.querySelector('input')).toBeNull();
    await click(me.querySelector('button')!);
    expect(me.textContent).not.toContain('Let character choose');
    await click(field('Use defaults', me));
    expect(report()).toEqual([{ characterId: 'me', mode: 'default' }]);
    fixture.componentInstance.cast.set([ALICE]);
    await settle(fixture);
    expect(report()).toEqual([]);
  });
});
