import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, nextFrame, pressKey, settle } from '../testing/dom';
import { MemoryCascadeDialog, type MemoryCascadeChoice } from './memory-cascade-dialog';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MemoryCascadeDialog],
  template: `
    <qt-memory-cascade-dialog
      [open]="open()"
      [memoryCount]="memoryCount()"
      [isSwipeGroup]="isSwipeGroup()"
      [swipeCount]="swipeCount()"
      (closed)="closes.set(closes() + 1)"
      (confirmed)="confirmations.set(confirmations().concat($event))"
    />
  `,
})
class Host {
  readonly open = signal(true);
  readonly memoryCount = signal(2);
  readonly isSwipeGroup = signal(false);
  readonly swipeCount = signal(1);
  readonly closes = signal(0);
  readonly confirmations = signal<MemoryCascadeChoice[]>([]);
}

/** A caller that gives no swipe count. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MemoryCascadeDialog],
  template: `<qt-memory-cascade-dialog [open]="true" [memoryCount]="2" [isSwipeGroup]="true" />`,
})
class UncountedHost {}

const dialog = () => document.querySelector<HTMLElement>('[data-qt-modal]');
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"][name="cascadeAction"]')];
const tickBox = () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const button = (name: string) => byText(name, dialog()!) as HTMLButtonElement;

function choose(input: HTMLInputElement): void {
  input.click();
}

describe('MemoryCascadeDialog', () => {
  afterEach(() => clearBody());

  async function show(setup: (host: Host) => void = () => {}) {
    const mounted = mount(Host);
    setup(mounted.fixture.componentInstance);
    await settle(mounted.fixture);
    return mounted;
  }

  it('is an alert dialog named by its title', async () => {
    await show();
    const shell = dialog()!;
    expect(shell.getAttribute('role')).toBe('alertdialog');
    expect(shell.classList.contains('max-w-md')).toBe(true);
    expect(shell.classList.contains('p-6')).toBe(true);
    const title = byText('Delete Message', shell);
    expect(title.tagName).toBe('H2');
    expect([...title.classList].sort()).toEqual(['mb-4', 'qt-heading-sm']);
    expect(shell.getAttribute('aria-labelledby')).toBe(title.id);
    expect(shell.querySelector('.qt-dialog-header')).toBeNull();
    expect(shell.querySelector('.qt-dialog-body')!.classList.contains('overflow-y-auto')).toBe(true);
  });

  it('draws nothing while closed', async () => {
    await show((host) => host.open.set(false));
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain('Delete Message');
  });

  it('counts the memories and singularises one', async () => {
    const { fixture } = await show();
    expect(byText('This message has 2 associated memories.').className).toBe('qt-text-small mb-4');

    fixture.componentInstance.memoryCount.set(1);
    await settle(fixture);
    expect(byText('This message has 1 associated memory.')).toBeTruthy();
    expect(byText('What would you like to do with the memories?').className).toBe('qt-text-small mb-4');
  });

  it('counts the swipes and singularises one (#281)', async () => {
    const { fixture } = await show((host) => {
      host.isSwipeGroup.set(true);
      host.swipeCount.set(3);
    });
    expect(byText('This message has 3 swipes with a total of 2 associated memories.')).toBeTruthy();

    fixture.componentInstance.memoryCount.set(1);
    fixture.componentInstance.swipeCount.set(1);
    await settle(fixture);
    expect(byText('This message has 1 swipe with a total of 1 associated memory.')).toBeTruthy();
  });

  it('takes a swipe group with no count given as one swipe', async () => {
    await settle(mount(UncountedHost).fixture);
    expect(byText('This message has 1 swipe with a total of 2 associated memories.')).toBeTruthy();
  });

  it('offers the three actions, each named and explained, with deletion chosen', async () => {
    await show();
    expect(radios().map((radio) => radio.value)).toEqual(['DELETE_MEMORIES', 'KEEP_MEMORIES', 'REGENERATE_MEMORIES']);
    expect(radios().map((radio) => radio.checked)).toEqual([true, false, false]);
    expect(radios().every((radio) => radio.className === 'mt-0.5')).toBe(true);
    const labels = radios().map((radio) => radio.closest('label')!);
    expect(labels.map((label) => label.querySelector('span')!.textContent)).toEqual([
      'Delete memories too',
      'Keep memories',
      'Delete and regenerate',
    ]);
    expect(labels.map((label) => label.querySelector('p')!.textContent!.trim())).toEqual([
      'Permanently remove associated memories',
      'Memories will be orphaned (no link to source message)',
      'Delete old memories and extract new ones from conversation context',
    ]);
    expect(radios()[0].closest('label')!.className).toBe(
      'flex items-start gap-3 cursor-pointer p-2 rounded-lg hover:qt-bg-surface-hover transition-colors',
    );
    expect(byText('Keep memories').className).toBe('qt-text-small font-medium');
    expect(byText('Permanently remove associated memories').className).toBe('qt-text-xs qt-text-secondary mt-0.5');

    expect(tickBox().checked).toBe(false);
    expect(tickBox().closest('label')!.textContent!.trim()).toBe('Remember this choice (can be changed in Settings)');
    expect(tickBox().closest('label')!.className).toBe(
      'flex items-center gap-2 cursor-pointer mb-6 p-2 rounded-lg hover:qt-bg-surface-hover transition-colors',
    );
  });

  it('confirms with the default action and nothing remembered', async () => {
    const { fixture } = await show();
    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'DELETE_MEMORIES', rememberChoice: false }]);
    expect(fixture.componentInstance.closes()).toBe(0);
  });

  it('confirms with the chosen action and the remembered tick', async () => {
    const { fixture } = await show();
    choose(radios()[2]);
    tickBox().click();
    await settle(fixture);
    expect(radios().map((radio) => radio.checked)).toEqual([false, false, true]);

    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'REGENERATE_MEMORIES', rememberChoice: true }]);

    choose(radios()[1]);
    tickBox().click();
    await settle(fixture);
    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()[1]).toEqual({ action: 'KEEP_MEMORIES', rememberChoice: false });
  });

  it('has the destructive footer: Cancel focused, and a red button that names the deed', async () => {
    const { fixture } = await show();
    await nextFrame();
    await settle(fixture);
    expect(button('Delete message').className).toBe('qt-button-destructive');
    expect(button('Cancel').className).toBe('qt-button-secondary');
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('closes on Cancel and on Escape, without asking about the choice made', async () => {
    const { fixture } = await show();
    await nextFrame();
    choose(radios()[1]);
    await settle(fixture);

    button('Cancel').click();
    expect(fixture.componentInstance.closes()).toBe(1);

    pressKey('Escape');
    await settle(fixture);
    expect(fixture.componentInstance.closes()).toBe(2);
    expect(fixture.componentInstance.confirmations()).toEqual([]);
    expect(document.body.textContent).not.toContain('Discard changes');
  });

  it('keeps the last choice while it stays on the page, closed and reopened', async () => {
    const { fixture } = await show();
    choose(radios()[1]);
    tickBox().click();
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    expect(dialog()).toBeNull();

    fixture.componentInstance.open.set(true);
    await settle(fixture);
    expect(radios().map((radio) => radio.checked)).toEqual([false, true, false]);
    expect(tickBox().checked).toBe(true);
  });
});
