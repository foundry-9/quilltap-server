import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { FilingChoice, ItemFolderPickerDialog, type FileableItem, type ItemFolderPickerWording } from './item-folder-picker-dialog';

// Mirrors the picker half of `__tests__/unit/components/item-browser/item-control-shared.test.tsx`.

const WORDING: ItemFolderPickerWording = {
  rootLabel: 'Inventory (top level)',
  noun: 'object',
  rootPhrase: 'the top of the inventory',
  rests: ['sits', 'sit'],
  moveNote: 'move note',
  copyNote: 'copy note',
  describeError: (error, fallback) => (error instanceof Error ? error.message : fallback),
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FilingChoice, ItemFolderPickerDialog],
  template: `
    <qt-item-folder-picker-dialog
      #picker
      kind="inventory"
      [mode]="mode()"
      [items]="items()"
      [container]="{ scope: 'general', id: null }"
      [wording]="wording"
      [file]="file"
      (filed)="calls.push('filed')"
      (closed)="calls.push('closed')"
    >
      @if (asks()) {
        <button qtFilingChoice type="button" [disabled]="picker.working()">with its pieces</button>
      }
    </qt-item-folder-picker-dialog>
  `,
})
class Host {
  readonly wording = WORDING;
  readonly mode = signal<'move' | 'copy'>('move');
  readonly items = signal<FileableItem[]>([
    { id: 'a', title: 'Lantern', folder: '' },
    { id: 'b', name: 'rope', folder: '' },
  ]);
  readonly asks = signal(false);
  readonly calls: string[] = [];
  readonly file = vi.fn(async (folder: string): Promise<{ folder?: string | null }[]> => [{ folder }]);
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let requests: ReturnType<typeof routedFetch>['requests'];

async function show(change: (host: Host) => void = () => {}) {
  const routed = routedFetch({
    'GET /api/v1/inventory?action=folders': { folders: [{ path: 'Tools', itemCount: 0 }] },
    'POST /api/v1/inventory?action=create-folder': { folder: { path: 'Lamps', name: 'Lamps' } },
  });
  requests = routed.requests;
  vi.stubGlobal('fetch', routed.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
  await vi.waitFor(() => expect(folder('Tools')).toBeTruthy());
}

const click = async (text: string) => {
  byText(text).click();
  await settle(fixture);
};
const folder = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent!.includes(name));
const choose = async (name: string) => {
  folder(name)!.click();
  await settle(fixture);
};

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('ItemFolderPickerDialog', () => {
  it('files the items in the chosen folder and says where they went', async () => {
    await show();
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Move 2 objects to a folder');
    expect(byText('move note')).toBeTruthy();
    await choose('Tools');
    await click('Move');
    await vi.waitFor(() => expect(fixture.componentInstance.calls).toEqual(['filed', 'closed']));
    expect(fixture.componentInstance.file).toHaveBeenCalledWith('Tools');
    expect(toasts.success).toHaveBeenCalledWith('2 objects now sit in "Tools"');
  });

  it('names one item, and says a copy is a copy', async () => {
    await show((host) => {
      host.mode.set('copy');
      host.items.set([{ id: 'a', title: 'Lantern', folder: 'Tools' }]);
    });
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Copy "Lantern" to a folder');
    await choose('Inventory (top level)');
    await click('Copy');
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('A copy of "Lantern" now sits in the top of the inventory'));
  });

  it('stays open on a refusal', async () => {
    await show((host) => host.file.mockRejectedValue(new Error('Refused')));
    await choose('Tools');
    await click('Move');
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Refused'));
    expect(fixture.componentInstance.calls).toEqual([]);
  });

  it('draws the kind’s own question under the list, only when it has one', async () => {
    await show();
    expect(document.querySelector('.mt-3')).toBeNull();
    fixture.componentInstance.asks.set(true);
    await settle(fixture);
    expect(byText('with its pieces').parentElement!.className).toBe('mt-3');
  });

  it('makes a folder in the items’ own tier', async () => {
    await show();
    await click('New folder…');
    const box = document.querySelector<HTMLInputElement>('[aria-label="New folder name"]')!;
    box.value = 'Lamps';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(fixture);
    await click('Create');
    await vi.waitFor(() =>
      expect(requests).toContainEqual(expect.objectContaining({ method: 'POST', body: { path: 'Lamps' } })),
    );
  });
});
