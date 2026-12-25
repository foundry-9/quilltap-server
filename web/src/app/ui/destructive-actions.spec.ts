import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, nextFrame, settle } from '../testing/dom';
import { DestructiveActions } from './destructive-actions';
import { Modal, ModalFooter } from './modal';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions],
  template: `
    <qt-destructive-actions
      [confirmLabel]="confirmLabel()"
      [busy]="busy()"
      [busyLabel]="busyLabel()"
      [confirmDisabled]="confirmDisabled()"
      [focusCancel]="focusCancel()"
      (confirmed)="confirms.set(confirms() + 1)"
      (cancelled)="cancels.set(cancels() + 1)"
    />
  `,
})
class Host {
  static focusCancel = true;

  readonly confirmLabel = signal('Delete chat');
  readonly busy = signal(false);
  readonly busyLabel = signal<string | undefined>(undefined);
  readonly confirmDisabled = signal(false);
  readonly focusCancel = signal(Host.focusCancel);
  readonly confirms = signal(0);
  readonly cancels = signal(0);
}

/** The footer of a bespoke delete dialog, as the surfaces draw it. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DestructiveActions, Modal, ModalFooter],
  template: `
    <qt-modal role="alertdialog" title="Delete this chat?" [dirty]="false">
      <input class="qt-input" aria-label="Type the word" />
      @if (secondStep()) {
        <qt-destructive-actions confirmLabel="Delete for good" />
      }
      <ng-container qtModalFooter>
        <qt-destructive-actions confirmLabel="Delete chat" cancelLabel="Keep it" [focusCancel]="focusCancel()" />
      </ng-container>
    </qt-modal>
  `,
})
class InDialog {
  readonly focusCancel = signal(true);
  readonly secondStep = signal(false);
}

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('qt-destructive-actions button')];

describe('qt-destructive-actions', () => {
  afterEach(() => {
    clearBody();
    Host.focusCancel = true;
  });

  it('draws Cancel and a red button that names what it does', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    const row = element.querySelector('qt-destructive-actions > div')!;
    expect(row.className).toBe('flex gap-3 justify-end');
    const [cancel, verb] = buttons();
    expect(buttons()).toHaveLength(2);
    expect(cancel!.textContent?.trim()).toBe('Cancel');
    expect(cancel!.className).toBe('qt-button-secondary');
    expect(cancel!.type).toBe('button');
    expect(verb!.textContent?.trim()).toBe('Delete chat');
    expect(verb!.className).toBe('qt-button-destructive');
    expect(verb!.type).toBe('button');
    expect(verb!.hasAttribute('aria-busy')).toBe(false);
    expect(element.querySelector('qt-destructive-actions')?.className).toBe('contents');
  });

  it('answers each button with its own output', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    byText('Cancel').click();
    expect(fixture.componentInstance.cancels()).toBe(1);
    expect(fixture.componentInstance.confirms()).toBe(0);
    byText('Delete chat').click();
    expect(fixture.componentInstance.confirms()).toBe(1);
    expect(fixture.componentInstance.cancels()).toBe(1);
  });

  it('marks Cancel for focus by default, and not when focusCancel is off', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(byText('Cancel').getAttribute('data-autofocus')).toBe('');
    expect(byText('Delete chat').hasAttribute('data-autofocus')).toBe(false);
    fixture.componentInstance.focusCancel.set(false);
    await settle(fixture);
    expect(byText('Cancel').hasAttribute('data-autofocus')).toBe(false);
  });

  it('Cancel takes focus when the footer is first drawn', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(document.activeElement).toBe(byText('Cancel'));
  });

  it('with focusCancel off, the footer takes no focus', async () => {
    Host.focusCancel = false;
    const before = document.activeElement;
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(document.activeElement).toBe(before);
  });

  it('while busy, disables both buttons and says so on the red one', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.busy.set(true);
    await settle(fixture);
    const [cancel, verb] = buttons();
    expect(cancel!.disabled).toBe(true);
    expect(verb!.disabled).toBe(true);
    expect(verb!.getAttribute('aria-busy')).toBe('true');
    // With no busy label the verb itself stays.
    expect(verb!.textContent?.trim()).toBe('Delete chat');

    fixture.componentInstance.busyLabel.set('Deleting chat');
    await settle(fixture);
    expect(verb!.textContent?.trim()).toBe('Deleting chat');
  });

  it('shows the busy label only while busy', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.busyLabel.set('Deleting chat');
    await settle(fixture);
    expect(buttons()[1]!.textContent?.trim()).toBe('Delete chat');
  });

  it('confirmDisabled holds back the red button only', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.confirmDisabled.set(true);
    await settle(fixture);
    const [cancel, verb] = buttons();
    expect(cancel!.disabled).toBe(false);
    expect(verb!.disabled).toBe(true);
    expect(verb!.hasAttribute('aria-busy')).toBe(false);
  });

  it('in a dialog, Cancel takes focus when it opens, under its own label', async () => {
    const { fixture } = mount(InDialog);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(byText('Keep it'));
  });

  it('a footer drawn in a dialog already open takes focus on its Cancel', async () => {
    const { fixture } = mount(InDialog);
    await settle(fixture);
    await nextFrame();
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Type the word"]')!;
    field.focus();
    fixture.componentInstance.secondStep.set(true);
    await settle(fixture);
    const second = document.querySelector('.qt-dialog-body qt-destructive-actions')!;
    expect(document.activeElement).toBe(byText('Cancel', second));
  });

  it('in a dialog with focusCancel off, a field that took focus keeps it', async () => {
    const { fixture } = mount(InDialog);
    fixture.componentInstance.focusCancel.set(false);
    await settle(fixture);
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Type the word"]')!;
    field.focus();
    await nextFrame();
    expect(document.activeElement).toBe(field);
  });
});
