import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, pressKey, settle } from '../testing/dom';
import { DeleteConfirmPopover } from './delete-confirm-popover';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover],
  template: `
    <div class="relative" data-testid="row">
      <button type="button" data-testid="toggle" aria-controls="the-popover" (click)="open.set(true)">Remove</button>
      <qt-delete-confirm-popover
        [open]="open()"
        [message]="message()"
        [confirmLabel]="confirmLabel()"
        [deleting]="deleting()"
        [popoverId]="popoverId()"
        [align]="align()"
        (cancelled)="cancels.set(cancels() + 1)"
        (confirmed)="confirms.set(confirms() + 1)"
      />
    </div>
  `,
})
class Host {
  readonly open = signal(true);
  readonly message = signal('Delete this item?');
  readonly confirmLabel = signal('Delete item');
  readonly deleting = signal(false);
  readonly popoverId = signal<string | undefined>(undefined);
  readonly align = signal<'start' | 'end'>('start');
  readonly cancels = signal(0);
  readonly confirms = signal(0);
}

/** Only the required inputs, to read the defaults. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover],
  template: `<qt-delete-confirm-popover [open]="true" confirmLabel="Delete profile" />`,
})
class Defaults {}

const popover = () => document.querySelector<HTMLElement>('.qt-popover');
const wrapper = () => document.querySelector<HTMLElement>('qt-delete-confirm-popover > div');
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('qt-delete-confirm-popover button')];

describe('qt-delete-confirm-popover', () => {
  afterEach(() => clearBody());

  it('renders nothing when closed', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    expect(element.querySelector('qt-delete-confirm-popover')?.children).toHaveLength(0);
    expect(popover()).toBeNull();
  });

  it('renders the popover when open, with the default question', async () => {
    const { fixture } = mount(Defaults);
    await settle(fixture);
    expect(byText('Delete this item?').tagName).toBe('P');
    expect(byText('Delete this item?').className).toBe('text-sm qt-text mb-4');
  });

  it('displays a custom message', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.message.set('Are you sure you want to delete this chat?');
    await settle(fixture);
    expect(byText('Are you sure you want to delete this chat?')).toBeTruthy();
  });

  it('emits cancelled when Cancel is clicked', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    byText('Cancel').click();
    expect(fixture.componentInstance.cancels()).toBe(1);
    expect(fixture.componentInstance.confirms()).toBe(0);
  });

  it('emits confirmed when the delete button is clicked', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    byText('Delete item').click();
    expect(fixture.componentInstance.confirms()).toBe(1);
    expect(fixture.componentInstance.cancels()).toBe(0);
  });

  it('disables both buttons while deleting', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.deleting.set(true);
    await settle(fixture);
    const [cancel, verb] = buttons();
    expect(cancel!.disabled).toBe(true);
    expect(verb!.disabled).toBe(true);
    expect(verb!.textContent?.trim()).toBe('Deleting...');
  });

  it('shows the loading state while deleting', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.deleting.set(true);
    await settle(fixture);
    const label = buttons()[1]!.querySelector('span')!;
    expect(label.className).toBe('flex items-center gap-2');
    expect(label.querySelector('span')?.className).toBe('qt-spinner-sm');
    expect(label.textContent?.trim()).toBe('Deleting...');
    expect(document.body.textContent).not.toContain('Delete item');
  });

  it('applies the qt-popover class', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(popover()?.className).toBe('qt-popover mt-2 min-w-48');
  });

  it('positions the popover absolutely, over the start of its parent', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect([...wrapper()!.classList].sort()).toEqual(['absolute', 'left-0', 'top-0', 'z-50']);
  });

  it('is a labelled alert dialog that focuses Cancel and closes on Escape (#277)', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.message.set('Delete tag?');
    fixture.componentInstance.confirmLabel.set('Delete tag');
    await settle(fixture);
    expect(popover()?.getAttribute('role')).toBe('alertdialog');
    expect(popover()?.getAttribute('aria-label')).toBe('Delete tag?');
    expect(document.activeElement).toBe(byText('Cancel'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(fixture.componentInstance.cancels()).toBe(1);
  });

  it('returns focus to the opener when it closes (#277)', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    const toggle = element.querySelector<HTMLButtonElement>('[data-testid="toggle"]')!;
    toggle.focus();
    toggle.click();
    await settle(fixture);
    expect(document.activeElement).toBe(byText('Cancel'));

    fixture.componentInstance.open.set(false);
    await settle(fixture);
    expect(document.activeElement).toBe(toggle);
  });

  it('returns focus to the opener when it is destroyed while open', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(document.activeElement).not.toBe(opener);
    fixture.destroy();
    expect(document.activeElement).toBe(opener);
  });

  it('names its red button with the given verb', async () => {
    const { fixture } = mount(Defaults);
    await settle(fixture);
    const [cancel, verb] = buttons();
    expect(verb!.textContent?.trim()).toBe('Delete profile');
    expect(verb!.className).toBe('qt-button-destructive qt-button-sm');
    expect(cancel!.className).toBe('qt-button-secondary qt-button-sm');
    expect(buttons().some((button) => button.textContent?.trim() === 'Delete')).toBe(false);
    expect(buttons().every((button) => button.type === 'button')).toBe(true);
  });

  it('hangs from the end of its parent when asked', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.align.set('end');
    await settle(fixture);
    expect([...wrapper()!.classList].sort()).toEqual(['absolute', 'right-0', 'top-full', 'z-50']);
  });

  it('takes an id for the toggle to point at, and has none otherwise', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(popover()?.hasAttribute('id')).toBe(false);
    fixture.componentInstance.popoverId.set('the-popover');
    await settle(fixture);
    expect(popover()?.id).toBe('the-popover');
  });

  it('stops its Escape at the document, and stops listening when closed', async () => {
    const beyond = vi.fn();
    window.addEventListener('keydown', beyond);
    const { fixture } = mount(Host);
    await settle(fixture);

    // The listener is the document's: one further out never hears the Escape.
    pressKey('Escape', byText('Cancel'));
    expect(fixture.componentInstance.cancels()).toBe(1);
    expect(beyond).not.toHaveBeenCalled();

    pressKey('Enter', byText('Cancel'));
    expect(fixture.componentInstance.cancels()).toBe(1);
    expect(beyond).toHaveBeenCalledTimes(1);

    fixture.componentInstance.open.set(false);
    await settle(fixture);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(fixture.componentInstance.cancels()).toBe(1);
    window.removeEventListener('keydown', beyond);
  });
});
