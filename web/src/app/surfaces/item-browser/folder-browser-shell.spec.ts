import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { OWN_TIER, type BrowserOrigin } from '@/lib/folder-browser/view';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { BROWSER_SLOTS, FolderBrowserShell, type BrowserFolderFiling, type BrowserToggles } from './folder-browser-shell';
import { folderBrowserState } from './folder-browser-state';

interface Thing {
  id: string;
  name: string;
  folder: string;
  origin?: BrowserOrigin;
}

const THINGS: Thing[] = [
  { id: 'lamp', name: 'Lamp', folder: '' },
  { id: 'rope', name: 'Rope', folder: 'Climbing' },
  { id: 'map', name: 'Map', folder: '', origin: { scope: 'group', id: 'g', name: 'Crew' } },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FolderBrowserShell, ...BROWSER_SLOTS],
  template: `
    <qt-folder-browser-shell
      [state]="state"
      [hasContainer]="hasContainer()"
      [loading]="loading()"
      testIdPrefix="things"
      rootLabel="Things"
      countNoun="thing"
      [text]="{ noContainer: 'Choose one.', folderEmpty: 'Nothing here.', noMatch: 'No match.' }"
      [toggles]="toggles()"
      [folderFiling]="filing"
      [folderHandlers]="handlers"
      [folderEntries]="folderEntries"
      [manageFolders]="manageFolders()"
      [scrollList]="scrollList()"
      [layout]="layout()"
    >
      <ng-container qtBrowserFilters><input aria-label="Search things" /></ng-container>
      @if (ownToggles()) {
        <ng-container qtBrowserTogglesBefore><span>before</span></ng-container>
      }
      <ng-template [qtBrowserItem]="state" let-thing><div class="qt-card">{{ thing.name }}</div></ng-template>
      <ng-container qtBrowserSelectActions><button type="button">Burn…</button></ng-container>
      <ng-container qtBrowserFooter><button type="button">+ New Thing</button></ng-container>
      <aside>a dialog</aside>
    </qt-folder-browser-shell>
  `,
})
class Host {
  readonly hasContainer = signal(true);
  readonly loading = signal(false);
  readonly things = signal(THINGS);
  readonly filtered = signal(THINGS);
  readonly searching = signal(false);
  readonly showShared = signal(true);
  readonly toggles = signal<BrowserToggles | undefined>(undefined);
  readonly ownToggles = signal(false);
  readonly manageFolders = signal<boolean | undefined>(undefined);
  readonly scrollList = signal(true);
  readonly layout = signal<'list' | 'grid'>('list');
  readonly filing = {
    open: vi.fn(),
    copyBlocked: (things: Thing[]) => (things.some((t) => t.id === 'lamp') ? 'One of a kind' : undefined),
  } satisfies BrowserFolderFiling<Thing>;
  readonly handlers = {
    submitNewFolder: vi.fn(async () => {}),
    renameFolder: vi.fn(async (_path: string, _name: string) => true),
    deleteFolder: vi.fn(async (_path: string) => {}),
  };
  readonly folderEntries = (row: { path: string }) => [{ key: 'move', label: `Move ${row.path}…` }];
  readonly state = folderBrowserState<Thing>(() => ({
    containerKey: 'character:c',
    items: this.things(),
    filtered: this.filtered(),
    tree: [],
    tierOf: (thing) => (thing.origin ? 'group:g' : OWN_TIER),
    characterView: true,
    showShared: this.showShared(),
    searching: this.searching(),
  }));
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
let host: Host;

async function show(change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  host = fixture.componentInstance;
  change(host);
  await settle(fixture);
}

const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const at = (id: string) => element.querySelector<HTMLElement>(`[data-testid="things-${id}"]`);
const cards = () => [...element.querySelectorAll('.qt-card')].map((card) => card.textContent);

afterEach(clearBody);

describe('FolderBrowserShell', () => {
  it('lays out filters, folder bar, folders, tiers, items and footer in order', async () => {
    await show();
    const text = element.textContent!;
    const order = ['New folder', 'Climbing', 'Group: Crew', 'Lamp', '+ New Thing', 'a dialog'].map((s) => text.indexOf(s));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(element.querySelector('nav')!.getAttribute('aria-label')).toBe('Things folders');
    expect(at('folder-row')!.textContent).toContain('1 thing');
    expect(at('tier-row')!.querySelector('.qt-badge-wardrobe-shared')!.textContent).toBe('Group');
  });

  it('every row the list spaces is a box of its own', async () => {
    await show();
    const list = at('folder-row')!.parentElement!.parentElement!;
    expect(list.className).toContain('space-y-1');
    expect([...list.children].map((child) => child.classList.contains('contents'))).not.toContain(true);
  });

  it('walks into folders and tiers, and back by the breadcrumb', async () => {
    await show();
    await click(byText('Climbing', at('folder-row')!));
    expect(cards()).toEqual(['Rope']);
    expect(byText('Climbing', at('folder-bar')!).getAttribute('aria-current')).toBe('page');
    await click(byText('Things'));
    await click(at('tier-row')!);
    expect(cards()).toEqual(['Map']);
    expect(byText('Group: Crew', at('folder-bar')!).getAttribute('aria-current')).toBe('page');
    // A borrowed tier's folders are not this browser's to change.
    expect(at('folder-bar')!.textContent).not.toContain('New folder');
  });

  it('says what is not there', async () => {
    await show((h) => h.hasContainer.set(false));
    expect(byText('Choose one.')).toBeTruthy();
    expect(at('folder-bar')).toBeNull();
    host.hasContainer.set(true);
    host.loading.set(true);
    await settle(fixture);
    expect(byText('Loading…')).toBeTruthy();
    host.loading.set(false);
    host.searching.set(true);
    host.filtered.set([]);
    await settle(fixture);
    expect(byText('No match.')).toBeTruthy();
    expect(byText('Searching everywhere')).toBeTruthy();
    host.searching.set(false);
    host.things.set([]);
    await settle(fixture);
    expect(byText('Nothing here.')).toBeTruthy();
  });

  it('draws the toggles row for the shared toggles or for the browser’s own', async () => {
    await show();
    expect(element.querySelector('.gap-x-4')).toBeNull();
    host.ownToggles.set(true);
    await settle(fixture);
    expect(element.querySelector('.gap-x-4')!.textContent).toContain('before');
    const archived = vi.fn();
    host.toggles.set({ archived: { checked: false, onChange: archived } });
    await settle(fixture);
    await click(element.querySelector<HTMLElement>('.gap-x-4 input')!);
    expect(archived).toHaveBeenCalledWith(true);
  });

  it('turning Show shared off inside a borrowed tier goes home', async () => {
    await show((h) => h.toggles.set({ shared: { checked: true, onChange: (next) => h.showShared.set(next) } }));
    host.state.navigate('group:g', '');
    await settle(fixture);
    await click(element.querySelector<HTMLElement>('.gap-x-4 input')!);
    host.showShared.set(true);
    await settle(fixture);
    expect(host.state.currentTier()).toBe(OWN_TIER);
  });

  it('opens the new-folder box, and hands Enter to the handlers', async () => {
    await show();
    await click(byText('New folder'));
    const box = element.querySelector<HTMLInputElement>('[aria-label="New folder name"]')!;
    expect(document.activeElement).toBe(box);
    box.value = 'Knots';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    pressKey('Enter', box);
    expect(host.state.newFolder.name()).toBe('Knots');
    expect(host.handlers.submitNewFolder).toHaveBeenCalledTimes(1);
    pressKey('Escape', box);
    await settle(fixture);
    expect(element.querySelector('[aria-label="New folder name"]')).toBeNull();
  });

  it('gives a folder row its menu, with the browser’s own entries', async () => {
    await show();
    await click(at('folder-row')!.querySelector<HTMLElement>('[aria-haspopup="menu"]')!);
    expect([...element.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)).toEqual([
      'Rename',
      'Move Climbing…',
      'Delete',
    ]);
    await click(byText('Delete'));
    expect(host.handlers.deleteFolder).toHaveBeenCalledWith('Climbing');
  });

  it('a browser may turn folder management off', async () => {
    await show((h) => h.manageFolders.set(false));
    expect(element.querySelector('[aria-haspopup="menu"]')).toBeNull();
    expect(at('folder-bar')!.textContent).not.toContain('Select');
  });

  it('files the selection from the select bar', async () => {
    await show();
    await click(byText('Select'));
    const bar = () => at('select-bar')!;
    expect(bar().textContent).toContain('0 selected');
    expect(bar().classList).toContain('sticky');
    expect((byText('Move to folder…') as HTMLButtonElement).disabled).toBe(true);
    expect(byText('Burn…', bar())).toBeTruthy();
    host.state.toggleSelected(THINGS[0]);
    await settle(fixture);
    expect(bar().textContent).toContain('1 selected');
    const copy = byText('Copy to folder…') as HTMLButtonElement;
    expect(copy.disabled).toBe(true);
    expect(copy.getAttribute('title')).toBe('One of a kind');
    await click(byText('Move to folder…'));
    expect(host.filing.open).toHaveBeenCalledWith([THINGS[0]], 'move');
    await click(byText('Cancel', bar()));
    expect(at('select-bar')).toBeNull();
  });

  it('lays folders and items out as tiles in the picture view, with tier rows across', async () => {
    await show((h) => {
      h.layout.set('grid');
      h.scrollList.set(false);
    });
    const grid = at('grid')!;
    expect(grid.querySelector('[aria-label="Open folder Climbing"]')).toBeTruthy();
    expect(at('tier-row')!.parentElement!.classList).toContain('col-span-full');
    expect(grid.contains(element.querySelector('.qt-card'))).toBe(true);
    expect(grid.parentElement!.className).not.toContain('overflow-y-auto');
    host.things.set([]);
    host.filtered.set([]);
    await settle(fixture);
    expect(at('grid')).toBeNull();
    expect(byText('Nothing here.')).toBeTruthy();
  });
});
