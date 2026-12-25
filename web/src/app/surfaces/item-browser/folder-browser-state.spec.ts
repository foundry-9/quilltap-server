import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { OWN_TIER } from '@/lib/folder-browser/view';

import { clearBody, mount, settle } from '../../testing/dom';
import { ToastService } from '../../ui/toast.service';
import {
  folderBrowserState,
  itemFolderHandlers,
  type FolderBrowserStateOptions,
  type ItemFolderOps,
} from './folder-browser-state';


interface Row {
  id: string;
  folder?: string | null;
  origin?: { scope: 'group'; id: string; name: string } | null;
}

const items: Row[] = [
  { id: 'hat', folder: 'Hats' },
  { id: 'cap', folder: 'Hats/Caps' },
  { id: 'coat', folder: '' },
  { id: 'cloak', folder: '', origin: { scope: 'group', id: 'g1', name: 'Crew' } },
];

function setup(overrides: Partial<FolderBrowserStateOptions<Row>> = {}) {
  const base: FolderBrowserStateOptions<Row> = {
    containerKey: 'character:c1',
    items,
    filtered: items,
    tree: [],
    tierOf: (item) => (item.origin ? `group:${item.origin.id}` : OWN_TIER),
    characterView: true,
    showShared: true,
    searching: false,
    ...overrides,
  };
  const options = signal(base);
  const state = folderBrowserState(options);
  return { state, change: (next: Partial<FolderBrowserStateOptions<Row>>) => options.update((o) => ({ ...o, ...next })) };
}

const ids = (rows: readonly Row[]) => rows.map((row) => row.id);

describe('folderBrowserState', () => {
  it('opens at the own tier root, showing root items, folder rows and shared tiers', () => {
    const { state } = setup();
    expect(state.currentTier()).toBe(OWN_TIER);
    expect(state.currentFolder()).toBe('');
    expect(state.managed()).toBe(true);
    expect(ids(state.visible())).toEqual(['coat']);
    expect(state.folderRows().map((row) => row.path)).toEqual(['Hats']);
    expect(state.sharedTierRows()).toHaveLength(1);
    expect(state.folderIsEmpty()).toBe(false);
  });

  it('navigates into a folder and shows only what sits there', () => {
    const { state } = setup();
    state.navigate(OWN_TIER, 'Hats');
    expect(ids(state.visible())).toEqual(['hat']);
    expect(state.folderRows().map((row) => row.path)).toEqual(['Hats/Caps']);
    expect(state.sharedTierRows()).toEqual([]);
  });

  it('a borrowed tier is labelled and never managed', () => {
    const { state } = setup();
    state.navigate('group:g1', '');
    expect(state.inOwnTier()).toBe(false);
    expect(state.managed()).toBe(false);
    expect(state.currentTierLabel()).toBe('Group: Crew');
    expect(ids(state.visible())).toEqual(['cloak']);
  });

  it('hiding shared tiers while inside one reads as the root', () => {
    const { state, change } = setup();
    state.navigate('group:g1', '');
    change({ showShared: false });
    expect(state.currentTier()).toBe(OWN_TIER);
  });

  it('manages nothing while no container is chosen', () => {
    expect(setup({ containerKey: '' }).state.managed()).toBe(false);
  });

  it('a new container opens at its root with select mode off and nothing selected', () => {
    const { state, change } = setup();
    state.navigate(OWN_TIER, 'Hats');
    state.setSelectMode(true);
    state.toggleSelected(items[0]);
    expect(ids(state.selectedItems())).toEqual(['hat']);

    change({ containerKey: 'character:c2' });

    expect(state.currentFolder()).toBe('');
    expect(state.selectMode()).toBe(false);
    expect(state.selectedIds().size).toBe(0);
  });

  it('leaving a folder or starting a search drops the selection', () => {
    const { state, change } = setup();
    state.navigate(OWN_TIER, 'Hats');
    state.toggleSelected(items[0]);
    expect(state.selectedIds().has('hat')).toBe(true);

    change({ searching: true });
    expect(state.selectedIds().size).toBe(0);
    expect(state.folderRows()).toEqual([]);

    change({ searching: false });
    state.navigate(OWN_TIER, '');
    expect(state.selectedIds().size).toBe(0);
  });

  it('a search shows every filtered item, wherever it is filed', () => {
    const { state } = setup({ searching: true, filtered: [items[1], items[3]] });
    expect(ids(state.visible())).toEqual(['cap', 'cloak']);
  });

  it('toggling an item twice deselects it, and leaving select mode empties the selection', () => {
    const { state } = setup();
    state.toggleSelected(items[2]);
    state.toggleSelected(items[2]);
    expect(state.selectedIds().size).toBe(0);
    state.setSelectMode(true);
    state.toggleSelected(items[2]);
    state.setSelectMode(false);
    expect(state.selectedIds().size).toBe(0);
  });

  it('the new-folder draft belongs to the view it was opened in', () => {
    const { state } = setup();
    state.newFolder.setName('Scarves');
    expect(state.newFolder.open()).toBe(true);
    state.navigate(OWN_TIER, 'Hats');
    expect(state.newFolder.open()).toBe(false);
    expect(state.newFolder.name()).toBe('');
  });

  it('reports an empty folder as empty', () => {
    const { state } = setup({ tree: [{ path: 'Empty', itemCount: 0 }] });
    state.navigate(OWN_TIER, 'Empty');
    expect(state.folderIsEmpty()).toBe(true);
  });
});

/** A browser as every surface builds one: the state is a field over required inputs. */
@Component({
  selector: 'qt-test-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `{{ state.currentFolder() || '(root)' }}: {{ state.visible().length }}, {{ state.selectMode() ? 'selecting' : 'browsing' }}`,
})
class TestBrowser {
  readonly containerKey = input.required<string>();
  readonly items = input.required<readonly Row[]>();
  readonly state = folderBrowserState<Row>(() => ({
    containerKey: this.containerKey(),
    items: this.items(),
    filtered: this.items(),
    tree: [],
    tierOf: () => OWN_TIER,
    characterView: false,
    showShared: false,
    searching: false,
  }));
  readonly handlers = itemFolderHandlers({
    state: this.state,
    ops: () => null,
    wording: { noun: 'item', rootPhrase: 'the top', created: String, movedUp: String },
    confirm: async () => false,
    describeError: (_error, fallback) => fallback,
  });
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TestBrowser],
  template: `<qt-test-browser #browser [containerKey]="containerKey()" [items]="items" />
    <button type="button" (click)="browser.state.navigate(own, 'Hats'); browser.state.setSelectMode(true)">Go</button>`,
})
class BrowserHost {
  readonly own = OWN_TIER;
  readonly items = items;
  readonly containerKey = signal('character:c1');
}

describe('in a component with required inputs', () => {
  afterEach(clearBody);

  it('is made before the inputs have values, and follows them after', async () => {
    const { fixture, element } = mount(BrowserHost, [{ provide: ToastService, useValue: {} }]);
    await settle(fixture);
    const shown = () => element.querySelector('qt-test-browser')!.textContent;
    expect(shown()).toBe('(root): 2, browsing');
    element.querySelector('button')!.click();
    await settle(fixture);
    expect(shown()).toBe('Hats: 1, selecting');
    fixture.componentInstance.containerKey.set('character:c2');
    await settle(fixture);
    expect(shown()).toBe('(root): 2, browsing');
  });
});

describe('itemFolderHandlers', () => {
  const toasts = { success: vi.fn(), error: vi.fn() };

  function withHandlers(ops: ItemFolderOps | null, confirmed = true, itemsIn?: (path: string) => number) {
    toasts.success.mockClear();
    toasts.error.mockClear();
    TestBed.configureTestingModule({ providers: [{ provide: ToastService, useValue: toasts }] });
    const confirm = vi.fn(async () => confirmed);
    const { state } = setup();
    const handlers = TestBed.runInInjectionContext(() =>
      itemFolderHandlers({
        state,
        ops: () => ops,
        itemsIn,
        wording: {
          noun: 'item',
          rootPhrase: 'the top of the wardrobe',
          created: (name) => `Made "${name}"`,
          movedUp: (count) => `${count} moved up`,
        },
        confirm,
        describeError: (_error, fallback) => fallback,
      }),
    );
    return { state, handlers, confirm };
  }

  const ops = () => ({
    create: vi.fn(async (path: string) => ({ name: path.split('/').pop() ?? '' })),
    rename: vi.fn(async (_path: string, name: string) => ({ name })),
    remove: vi.fn(async (_path: string) => ({ movedItems: 2 })),
  });

  it('creates the draft folder inside the current folder and closes the draft', async () => {
    const o = ops();
    const { state, handlers } = withHandlers(o);
    state.navigate(OWN_TIER, 'Hats');
    state.newFolder.setName('  Berets  ');
    await handlers.submitNewFolder();
    expect(o.create).toHaveBeenCalledWith('Hats/Berets');
    expect(toasts.success).toHaveBeenCalledWith('Made "Berets"');
    expect(state.newFolder.open()).toBe(false);
  });

  it('keeps the draft open when the folder is refused', async () => {
    const o = ops();
    o.create.mockRejectedValue(new Error('taken'));
    const { state, handlers } = withHandlers(o);
    state.newFolder.setName('Hats');
    await handlers.submitNewFolder();
    expect(toasts.error).toHaveBeenCalledWith('The folder would not be made');
    expect(state.newFolder.open()).toBe(true);
  });

  it('counts what a delete will move up, and steps out of the deleted folder', async () => {
    const o = ops();
    const { state, handlers, confirm } = withHandlers(o);
    state.navigate(OWN_TIER, 'Hats/Caps');
    await handlers.deleteFolder('Hats');
    expect(confirm).toHaveBeenCalledWith({
      body: 'Send its 2 items up to the top of the wardrobe? Only the folder itself goes.',
      confirmLabel: 'Remove folder',
      tone: 'danger',
    });
    expect(o.remove).toHaveBeenCalledWith('Hats');
    expect(toasts.success).toHaveBeenCalledWith('2 items moved up');
    expect(state.currentFolder()).toBe('');
  });

  it('counts what the folder holds, not what is listed, when told how', async () => {
    const itemsIn = vi.fn(() => 5);
    const { handlers, confirm } = withHandlers(ops(), true, itemsIn);
    await handlers.deleteFolder('Hats');
    expect(itemsIn).toHaveBeenCalledWith('Hats');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('Send its 5 items up') }));
  });

  it('says nothing and stays put when the folder was kept after all', async () => {
    const o = { ...ops(), remove: vi.fn(async (_path: string) => null) };
    const { state, handlers } = withHandlers(o);
    state.navigate(OWN_TIER, 'Hats');
    await handlers.deleteFolder('Hats');
    expect(o.remove).toHaveBeenCalledWith('Hats');
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
    expect(state.currentFolder()).toBe('Hats');
  });

  it('does nothing when the delete is not confirmed', async () => {
    const o = ops();
    await withHandlers(o, false).handlers.deleteFolder('Hats');
    expect(o.remove).not.toHaveBeenCalled();
  });

  it('toasts a refusal and reports a failed rename', async () => {
    const o = ops();
    o.rename.mockRejectedValue(new Error('taken'));
    expect(await withHandlers(o).handlers.renameFolder('Hats', 'Caps')).toBe(false);
    expect(toasts.error).toHaveBeenCalledWith('The folder would not be renamed');
  });

  it('is a no-op with no container chosen', async () => {
    const { handlers, confirm } = withHandlers(null);
    expect(await handlers.renameFolder('Hats', 'Caps')).toBe(false);
    await handlers.deleteFolder('Hats');
    expect(confirm).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
  });
});
