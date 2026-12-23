import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { ItemKind } from '@/lib/folder-browser/item-kind';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ITEM_CONTROL_SLOTS, ItemControlShell, itemControlState } from './item-control-shell';

// Mirrors the control half of `__tests__/unit/components/item-browser/item-control-shared.test.tsx`.

let initial: WardrobeContainer | null = null;
let kind: ItemKind = 'inventory';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemControlShell, ...ITEM_CONTROL_SLOTS],
  template: `
    <qt-item-control-shell
      [kind]="kind"
      [state]="state"
      [asTab]="asTab()"
      [fixedContainer]="fixed()"
      [overlayOpen]="overlayOpen()"
      (closed)="closed()"
    >
      <p>the browser</p>
      <ng-container qtItemControlAdornment><i>avatar</i></ng-container>
      <ng-container qtItemControlOverlays><p>an overlay</p></ng-container>
    </qt-item-control-shell>
  `,
})
class Host {
  readonly kind = kind;
  readonly state = itemControlState(kind, () => initial);
  readonly asTab = signal(false);
  readonly fixed = signal(false);
  readonly overlayOpen = signal(false);
  readonly closed = vi.fn();
}

const dialogs = { confirm: vi.fn(), alert: vi.fn() };
let fixture: ComponentFixture<Host>;

async function show(
  opts: { kind?: ItemKind; initial?: WardrobeContainer | null; characters?: { id: string; name: string }[] } = {},
  change: (host: Host) => void = () => {},
) {
  kind = opts.kind ?? 'inventory';
  initial = opts.initial ?? null;
  const { fetchImpl } = routedFetch({
    'GET /api/v1/characters': { characters: opts.characters ?? [{ id: 'c2', name: 'Percival' }, { id: 'c1', name: 'Bertram' }] },
    'GET /api/v1/projects': { projects: [{ id: 'p2', name: '' }, { id: 'p1', name: 'The Quest' }] },
    'GET /api/v1/groups': { groups: [] },
  });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: DialogService, useValue: dialogs }]);
  ({ fixture } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await vi.waitFor(() => expect(fixture.componentInstance.state.catalogue().loading).toBe(false));
  await settle(fixture);
}

const select = () => document.querySelector<HTMLSelectElement>('select');

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('itemControlState', () => {
  it('starts on the opener’s container', async () => {
    await show({ initial: { scope: 'project', id: 'p1' } });
    expect(fixture.componentInstance.state.container()).toEqual({ scope: 'project', id: 'p1' });
    expect(fixture.componentInstance.state.containerLabel()).toBe('The Quest');
  });

  it.each([
    ['wardrobe', 'Bertram'],
    ['inventory', "Bertram's inventory"],
  ] as const)('else on the first character, labelled in the words of the %s', async (which, label) => {
    await show({ kind: which });
    expect(fixture.componentInstance.state.container()).toEqual({ scope: 'character', id: 'c1' });
    expect(fixture.componentInstance.state.containerLabel()).toBe(label);
  });

  it('else on Quilltap General, with no characters', async () => {
    await show({ characters: [] });
    expect(fixture.componentInstance.state.container()).toEqual({ scope: 'general', id: null });
    expect(fixture.componentInstance.state.containerLabel()).toBe('Quilltap General');
  });

  it('knows while a confirmation or an alert is up', async () => {
    await show();
    const { state } = fixture.componentInstance;
    let answer: (value: boolean) => void = () => {};
    dialogs.confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const asked = state.requestConfirmation({ body: 'Sure?', confirmLabel: 'Delete object', tone: 'danger' });
    expect(state.confirming()).toBe(true);
    answer(true);
    expect(await asked).toBe(true);
    expect(state.confirming()).toBe(false);
    dialogs.alert.mockRejectedValue(new Error('gone'));
    await expect(state.requestAlert('No', ['Understood'])).rejects.toThrow('gone');
    expect(state.confirming()).toBe(false);
  });
});

describe('ItemControlShell', () => {
  it('is a dialog with the select, Done, and the overlays beside it', async () => {
    await show();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Inventory');
    expect(document.querySelector(`label[for="${select()!.id}"]`)!.textContent).toBe('Inventory:');
    expect(select()!.value).toBe('character:c1');
    expect([...select()!.querySelectorAll('optgroup')].map((group) => group.label)).toEqual(['Characters', 'General', 'Projects']);
    expect([...select()!.options].map((option) => option.textContent)).toEqual([
      'Bertram',
      'Percival',
      'Quilltap General',
      'The Quest',
      'Untitled project',
    ]);
    expect(dialog.textContent).toContain('the browser');
    expect(dialog.textContent).toContain('avatar');
    expect(dialog.contains(byText('an overlay'))).toBe(false);
    byText('Done').click();
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('says who can reach a shared container, and drops the note for a character', async () => {
    await show({ initial: { scope: 'general', id: null } });
    expect(document.body.textContent).toContain('every character who can reach this library can carry what is here');
    select()!.value = 'character:c2';
    select()!.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(fixture.componentInstance.state.container()).toEqual({ scope: 'character', id: 'c2' });
    expect(document.body.textContent).not.toContain('can reach this');
  });

  it('holds still under an overlay', async () => {
    await show({}, (host) => host.overlayOpen.set(true));
    pressKey('Escape', document.querySelector('[role="dialog"]')!);
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
    fixture.componentInstance.overlayOpen.set(false);
    await settle(fixture);
    pressKey('Escape', document.querySelector('[role="dialog"]')!);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('is bare in a tab, and has no select when pinned to one tier', async () => {
    await show({}, (host) => host.asTab.set(true));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const frame = () => [...byText('the browser').parentElement!.classList].sort();
    expect(frame()).toEqual(['flex', 'flex-col', 'h-full', 'min-h-0', 'overflow-y-auto', 'p-4', 'qt-inventory-tab']);
    fixture.componentInstance.fixed.set(true);
    await settle(fixture);
    expect(select()).toBeNull();
    expect(frame()).toEqual(['flex', 'flex-col', 'min-h-0']);
  });
});
