import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { ToastService } from '../../ui/toast.service';
import { DestinationPickerDialog, type DestinationMode } from './destination-picker-dialog';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestinationPickerDialog],
  template: `
    <qt-destination-picker-dialog
      [mode]="mode()"
      subject='"Lantern"'
      [containerKey]="containerKey()"
      [folders]="[{ path: 'Tools' }, { path: 'Tools/Lamps' }]"
      [loading]="loading()"
      rootLabel="Inventory (top level)"
      [createFolder]="createFolder"
      [creating]="false"
      [currentFolder]="currentFolder()"
      [working]="working()"
      [submitBlocked]="blocked()"
      note="Folders are for browsing."
      (closed)="closed()"
      (submitted)="submitted($event)"
    >
      <ng-container qtDestinationContainer><p>a store select</p></ng-container>
      <p>extra fields</p>
    </qt-destination-picker-dialog>
  `,
})
class Host {
  readonly mode = signal<DestinationMode>('move');
  readonly containerKey = signal('a');
  readonly loading = signal(false);
  readonly currentFolder = signal<string | null>('Tools');
  readonly working = signal(false);
  readonly blocked = signal(false);
  readonly createFolder = vi.fn(async (path: string) => ({ path }));
  readonly closed = vi.fn();
  readonly submitted = vi.fn();
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;

async function show(change: (host: Host) => void = () => {}) {
  ({ fixture } = mount(Host, [{ provide: ToastService, useValue: toasts }]));
  change(fixture.componentInstance);
  await settle(fixture);
}

const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const option = (name: string) => options().find((o) => o.textContent!.includes(name))!;
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const button = (text: string) => byText(text) as HTMLButtonElement;

afterEach(() => {
  clearBody();
  vi.clearAllMocks();
});

describe('DestinationPickerDialog', () => {
  it('is titled by its mode and lists the tree, the root first', async () => {
    await show();
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Move "Lantern" to a folder');
    expect(options().map((o) => o.style.paddingLeft)).toEqual(['8px', '24px', '40px']);
    expect(options()[0].textContent!.trim()).toBe('Inventory (top level)');
    fixture.componentInstance.mode.set('link');
    await settle(fixture);
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Hard link "Lantern" to a folder');
    expect(button('Link')).toBeTruthy();
  });

  it('draws the container chooser above the tree and the rest below it', async () => {
    await show();
    const text = document.querySelector('.qt-dialog-body')!.textContent!;
    expect(text.indexOf('a store select')).toBeLessThan(text.indexOf('Inventory (top level)'));
    expect(text.indexOf('extra fields')).toBeGreaterThan(text.indexOf('Lamps'));
  });

  it('a move cannot choose the folder the items share; a copy can', async () => {
    await show();
    const here = option('Tools');
    expect(here.disabled).toBe(true);
    expect(here.getAttribute('title')).toBe('Already here');
    expect(here.textContent).toContain('(here now)');
    fixture.componentInstance.mode.set('copy');
    await settle(fixture);
    expect(option('Tools').disabled).toBe(false);
  });

  it('hands over the chosen folder, once one is chosen', async () => {
    await show();
    expect(button('Move').disabled).toBe(true);
    await click(option('Lamps'));
    expect(option('Lamps').getAttribute('aria-selected')).toBe('true');
    fixture.componentInstance.blocked.set(true);
    await settle(fixture);
    expect(button('Move').disabled).toBe(true);
    fixture.componentInstance.blocked.set(false);
    await settle(fixture);
    await click(button('Move'));
    expect(fixture.componentInstance.submitted).toHaveBeenCalledWith('Tools/Lamps');
  });

  it('a save starts at the top', async () => {
    await show((host) => {
      host.mode.set('save');
      host.currentFolder.set(null);
    });
    await click(button('Save'));
    expect(fixture.componentInstance.submitted).toHaveBeenCalledWith('');
  });

  it('another container clears the choice', async () => {
    await show();
    await click(option('Lamps'));
    fixture.componentInstance.containerKey.set('b');
    await settle(fixture);
    expect(options().some((o) => o.getAttribute('aria-selected') === 'true')).toBe(false);
  });

  it('makes a new folder under the highlighted one and highlights it', async () => {
    await show();
    await click(option('Lamps'));
    await click(button('New folder…'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="New folder name"]')!;
    expect(document.activeElement).toBe(input);
    expect(button('Create').disabled).toBe(true);
    input.value = ' Oil ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    pressKey('Enter', input);
    await settle(fixture);
    expect(fixture.componentInstance.createFolder).toHaveBeenCalledWith('Tools/Lamps/Oil');
    expect(document.querySelector('[aria-label="New folder name"]')).toBeNull();
    await click(button('Move'));
    expect(fixture.componentInstance.submitted).toHaveBeenCalledWith('Tools/Lamps/Oil');
  });

  it('says why a folder was not made, and Escape in its box leaves the dialog open', async () => {
    await show((host) => host.createFolder.mockRejectedValue(new Error('That name is taken')));
    await click(button('New folder…'));
    const input = document.querySelector<HTMLInputElement>('[aria-label="New folder name"]')!;
    input.value = 'Oil';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    pressKey('Enter', input);
    await settle(fixture);
    expect(toasts.error).toHaveBeenCalledWith('That name is taken');
    pressKey('Escape', input);
    await settle(fixture);
    expect(document.querySelector('[aria-label="New folder name"]')).toBeNull();
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  });

  it('stays while it works', async () => {
    await show((host) => host.working.set(true));
    expect(button('Moving…').disabled).toBe(true);
    pressKey('Escape', document.querySelector('[data-qt-modal]')!);
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
    fixture.componentInstance.working.set(false);
    await settle(fixture);
    await click(button('Cancel'));
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('says it is loading', async () => {
    await show((host) => host.loading.set(true));
    expect(byText('Loading folders…')).toBeTruthy();
  });
});
