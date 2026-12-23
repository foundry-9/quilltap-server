import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { clearBody, mount, nextFrame, pressMouse, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { Modal } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { WardrobeBrowser } from './wardrobe-browser';
import type { PronounGuidanceFilter, WardrobeListData } from './wardrobe-data';
import { PROJECT, button, buttons, field, garment, person, shared, wardrobeFetch } from './wardrobe-fixtures';
import { wardrobeItemActions } from './wardrobe-item-actions';

// Mirrors `__tests__/unit/components/wardrobe/wardrobe-browser.folders.test.tsx`
// and the browser's half of `wardrobe-pronoun-guidance-menu.test.tsx`.

const COAT = garment('coat', 'Greatcoat');
const GOWN = garment('gown', 'Evening Gown', { folder: 'Formal/Evening' });
const GLOVES = garment('gloves', 'Opera Gloves', { folder: 'Formal', types: ['accessories'] });
const BORROWED = shared('cape', 'Project Cape', PROJECT, { folder: 'Capes' });
const ENSEMBLE = garment('outfit', 'Evening Ensemble', { componentItemIds: ['coat'] });

/** The browser in a dialog, held as the Wardrobe holds it: an overlay keeps the dialog open. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, WardrobeBrowser],
  template: `
    <qt-modal title="Wardrobe" [closeOnClickOutside]="!actions.overlayOpen()" (closed)="closed()">
      <qt-wardrobe-browser
        [container]="container()"
        [data]="data()"
        [actions]="actions"
        [showArchived]="archived()"
        (showArchivedChanged)="archived.set($event)"
        [pronounFilter]="filter()"
        [canImportFromInstructions]="true"
        (importFromInstructions)="brief($event)"
      />
    </qt-modal>
  `,
})
class Host {
  readonly container = signal<WardrobeContainer>({ scope: 'character', id: 'c1' });
  readonly items = signal<TierItem[]>([COAT, GOWN, GLOVES]);
  readonly archived = signal(false);
  readonly filter = signal<PronounGuidanceFilter | undefined>(undefined);
  readonly data = computed<WardrobeListData>(() => ({
    listItems: this.items,
    resolutionPool: this.items,
    characterItems: signal([]),
    loading: signal(false),
    projectId: signal(null),
    canManage: (item) => this.container().scope !== 'character' || Boolean(item.characterId),
  }));
  readonly closed = vi.fn();
  readonly brief = vi.fn();
  readonly actions = wardrobeItemActions({
    container: this.container,
    chatId: () => null,
    requestConfirmation: async () => true,
  });
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let server: ReturnType<typeof wardrobeFetch>;
const { click, type } = person(() => fixture);
const query = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
const folders = () => query('wardrobe-folder-row');
const tiers = () => query('wardrobe-tier-row');
const titles = () => [...document.querySelectorAll('.qt-card-interactive span[title].text-sm')].map((title) => title.textContent);
const open = (row: HTMLElement) => click(row.querySelector<HTMLElement>('button') ?? row);
const search = (text: string) => type(field('Search wardrobe by title'), text);
const options = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="Folders"] [role="option"]')];
const option = (name: string) => options().find((candidate) => candidate.textContent!.includes(name))!;

async function show(change: (host: Host) => void = () => {}) {
  server = wardrobeFetch({
    'GET /api/v1/characters/c1/wardrobe': {
      folders: [
        { path: 'Formal', name: 'Formal', itemCount: 1 },
        { path: 'Formal/Evening', name: 'Evening', itemCount: 1 },
        { path: 'Rainy days', name: 'Rainy days', itemCount: 0 },
      ],
    },
    'POST /api/v1/characters/c1/wardrobe': { items: [] },
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await nextFrame();
  await vi.waitFor(() => expect(document.body.textContent).not.toContain('Loading'));
  await settle(fixture);
}
const file = async (entry: string) => {
  await click(button('More actions'));
  await click(button(entry));
  await vi.waitFor(() => expect(options().length).toBeGreaterThan(0));
  await settle(fixture);
};

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the wardrobe browser', () => {
  it('lists the root’s folders, empty ones too, then its own items, and walks in and out', async () => {
    await show();
    await vi.waitFor(() => expect(folders()).toHaveLength(2));
    expect(folders()[0].textContent).toContain('Formal');
    expect(folders()[0].textContent).toContain('1 item');
    expect(titles()).toEqual(['Greatcoat']);
    await open(folders()[0]);
    expect(titles()).toEqual(['Opera Gloves']);
    expect(folders().map((row) => row.textContent)).toEqual([expect.stringContaining('Evening')]);
    await click(button('Import from instructions'));
    expect(fixture.componentInstance.brief).toHaveBeenCalledWith('Formal');
    await click(button('Wardrobe', document.querySelector('nav[aria-label="Wardrobe folders"]')!));
    expect(titles()).toEqual(['Greatcoat']);
    await open(folders()[1]);
    expect(document.body.textContent).toContain('Nothing hangs here yet.');
  });

  it('searches everywhere, and says where each hit is filed', async () => {
    await show();
    await search('o');
    expect(titles().sort()).toEqual(['Evening Gown', 'Greatcoat', 'Opera Gloves']);
    expect(folders()).toHaveLength(0);
    expect(document.body.textContent).toContain('Searching everywhere');
    expect(query('wardrobe-folder-crumb').map((crumb) => crumb.textContent!.trim()).sort()).toEqual([
      'Formal',
      'Formal › Evening',
    ]);
    await search('nobody has this');
    expect(document.body.textContent).toContain('No items match this filter.');
  });

  it('puts each wardrobe a character borrows from in a row of its own', async () => {
    await show((host) => host.items.set([COAT, BORROWED]));
    expect(tiers()).toHaveLength(1);
    expect(tiers()[0].textContent).toContain('Project: Blackwood');
    expect(titles()).toEqual(['Greatcoat']);
    await open(tiers()[0]);
    expect(folders()[0].textContent).toContain('Capes');
    expect(buttons('New folder')).toHaveLength(0);
    expect(buttons('Select')).toHaveLength(0);
  });

  it('drops the borrowed ones when Show shared is unticked, in a search too', async () => {
    await show((host) => host.items.set([COAT, BORROWED]));
    await search('a');
    expect(titles().sort()).toEqual(['Greatcoat', 'Project Cape']);
    await click(field('Show shared'));
    expect(titles()).toEqual(['Greatcoat']);
    await search('');
    expect(tiers()).toHaveLength(0);
    expect(fixture.componentInstance.archived()).toBe(false);
  });

  it('lists a shared wardrobe’s own items, with no tiers and nothing about sharing', async () => {
    await show((host) => {
      host.container.set({ scope: 'project', id: 'p1' });
      host.items.set([{ ...BORROWED, folder: '' }]);
    });
    expect(titles()).toEqual(['Project Cape']);
    expect(tiers()).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Show shared');
  });

  it('narrows by slot, by kind and by what was never worn', async () => {
    const worn = { ...COAT, wear: { wearCount: 1, lastWornAt: '2026-10-01T00:00:00Z' } } as TierItem;
    await show((host) => host.items.set([worn, { ...GLOVES, folder: '' }, ENSEMBLE]));
    await click(button('Accessories', document.querySelector('[role="dialog"]')!));
    expect(titles()).toEqual(['Opera Gloves']);
    await click(button('All'));
    await click(field('Never worn'));
    expect(titles()).toEqual(['Opera Gloves']);
    await click(field('Never worn'));
    await click(button('Outfits'));
    expect(titles()).toEqual(['Evening Ensemble']);
  });

  it('keeps to the character’s pronouns when told to, and says how many it holds back', async () => {
    const aware = signal(true);
    await show((host) => {
      host.items.set([COAT, garment('tie', 'Necktie', { pronounGuidance: ['he'] })]);
      const shows = (item: { pronounGuidance?: readonly string[] | null }) => !aware() || !item.pronounGuidance?.length;
      host.filter.set({
        applies: signal(true),
        aware,
        setAware: (next) => aware.set(next),
        shows,
        offer: (items) => items.filter(shows),
        countHeldBack: () => 1,
      });
    });
    expect(titles()).toEqual(['Greatcoat']);
    expect(document.body.textContent).toContain('(1 hidden)');
    await click(field('Pronoun-aware'));
    expect(titles()).toEqual(['Greatcoat', 'Necktie']);
  });

  it('selects only what may be managed, several at once', async () => {
    await show((host) => host.items.set([COAT, shared('hat', 'Borrowed Hat', PROJECT)]));
    await click(button('Select'));
    await search('a');
    expect(titles().sort()).toEqual(['Borrowed Hat', 'Greatcoat']);
    expect(document.querySelector('[aria-label="Select Borrowed Hat"]')).toBeNull();
    await click(field('Select Greatcoat'));
    expect(query('wardrobe-select-bar')[0].textContent).toContain('1 selected');
  });

  it('will not move an item to the folder it is in, but will copy it there', async () => {
    await show();
    await vi.waitFor(() => expect(folders()).toHaveLength(2));
    await open(folders()[0]);
    await file('Move to folder…');
    expect(option('Formal').disabled).toBe(true);
    expect(option('top level').disabled).toBe(false);
    expect(button('Move').disabled).toBe(true);
    // A press inside the picker is not one outside the dialog beneath (bug 229).
    pressMouse(option('top level'));
    await click(option('top level'));
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
    expect(button('Move').disabled).toBe(false);
    await click(button('Cancel'));
    await file('Copy to folder…');
    expect(option('Formal').disabled).toBe(false);
    expect(document.querySelector('[type="radio"]')).toBeNull();
  });

  it('asks what becomes of an outfit’s pieces when it is filed', async () => {
    await show((host) => host.items.set([COAT, ENSEMBLE]));
    await vi.waitFor(() => expect(folders()).toHaveLength(2));
    await click(button('Outfits'));
    await file('Move to folder…');
    expect(document.body.textContent).toContain('This outfit bundles 1 component');
    expect(field('Move the components along with it').checked).toBe(true);
    await click(field('Copy the components (originals stay behind)'));
    await click(option('Formal'));
    await click(button('Move'));
    await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].url).toContain('action=move-items');
    expect(server.writes()[0].body).toEqual({ itemIds: ['outfit'], folder: 'Formal', components: 'copy' });
  });

  it('asks "and the pieces?" above itself, with the safe answers beside the chosen one', async () => {
    await show((host) => host.items.set([COAT, ENSEMBLE]));
    await click(button('Outfits'));
    await click(button('More actions'));
    await click(document.querySelector<HTMLElement>('[data-action="pronoun-guidance"]')!);
    await click(document.querySelector<HTMLElement>('[data-action="pronouns-she"]')!);
    await nextFrame();
    const dialog = document.querySelector<HTMLElement>('[data-testid="pronoun-guidance-scope-dialog"]')!;
    expect(dialog.querySelector('.qt-dialog-title')!.textContent).toBe('A Matter of Tailoring');
    expect(document.activeElement).toBe(button('The outfit and its pieces', dialog));
    await click(button('Only the outfit', dialog));
    await vi.waitFor(() => expect(server.writes()).toHaveLength(1));
    expect(server.writes()[0].body).toMatchObject({ itemIds: ['outfit'], components: 'none' });
    expect(document.querySelector('[data-testid="pronoun-guidance-scope-dialog"]')).toBeNull();
  });
});
