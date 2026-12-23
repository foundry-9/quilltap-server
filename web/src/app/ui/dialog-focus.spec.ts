import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, nextFrame, pressKey, settle } from '../testing/dom';
import { DIALOG_FOCUSABLE, DialogFocus, mintDialogId } from './dialog-focus';

/** A dialog drawn only while open, as `qt-modal` draws its own. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocus],
  template: `
    <button type="button" data-testid="opener">Opener</button>
    @if (mounted()) {
      <div role="dialog" aria-label="Test dialog" tabindex="-1" qtDialogFocus>
        @if (!empty()) {
          <button type="button">First</button>
          <button type="button" disabled>Held back</button>
          <button type="button" [attr.data-autofocus]="marked() ? '' : null" [disabled]="cancelDisabled()">Cancel</button>
        }
      </div>
    }
  `,
})
class Dialog {
  readonly mounted = signal(true);
  readonly marked = signal(true);
  readonly cancelDisabled = signal(false);
  readonly empty = signal(false);
}

/** A surface that stays mounted and binds its open state. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocus],
  template: `
    <button type="button" data-testid="opener">Opener</button>
    <div role="dialog" aria-label="Kept dialog" tabindex="-1" [qtDialogFocus]="open()">
      <button type="button">Inside</button>
    </div>
  `,
})
class Kept {
  readonly open = signal(false);
}

const box = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const opener = () => document.querySelector<HTMLButtonElement>('[data-testid="opener"]')!;

describe('qtDialogFocus', () => {
  afterEach(() => clearBody());

  it('moves focus to the [data-autofocus] control when focus is outside the dialog', async () => {
    const { fixture } = mount(Dialog);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(byText('Cancel'));
  });

  it('moves focus to the dialog itself when nothing is marked', async () => {
    const { fixture } = mount(Unmarked);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(box());
  });

  it('passes over a disabled [data-autofocus] control for the dialog itself', async () => {
    const { fixture } = mount(DisabledCancel);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(box());
  });

  it('leaves focus alone when something inside the dialog already took it', async () => {
    const { fixture } = mount(Dialog);
    await settle(fixture);
    byText('First').focus();
    await nextFrame();
    expect(document.activeElement).toBe(byText('First'));
  });

  it('keeps Tab and Shift+Tab cycling inside the dialog, past disabled controls', async () => {
    const { fixture } = mount(Dialog);
    await settle(fixture);
    await nextFrame();
    const first = byText('First');
    const last = byText('Cancel');
    expect([...box().querySelectorAll(DIALOG_FOCUSABLE)]).toEqual([first, last]);

    last.focus();
    const forward = pressKey('Tab');
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    const backward = pressKey('Tab', first, { shiftKey: true });
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    // From the dialog box itself, Shift+Tab goes to the last stop.
    box().focus();
    const fromBox = pressKey('Tab', box(), { shiftKey: true });
    expect(fromBox.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it('leaves a Tab between two stops to the browser, and other keys alone', async () => {
    const { fixture } = mount(Dialog);
    await settle(fixture);
    const first = byText('First');
    first.focus();
    expect(pressKey('Tab', first).defaultPrevented).toBe(false);
    expect(pressKey('Enter', first).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it('swallows Tab in a dialog with nothing to focus', async () => {
    const { fixture } = mount(Dialog);
    fixture.componentInstance.empty.set(true);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(box());
    expect(pressKey('Tab', box()).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box());
  });

  it('hands an editor back its caret as well as its focus', async () => {
    const { fixture } = mount(Dialog);
    fixture.componentInstance.mounted.set(false);
    await settle(fixture);
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.tabIndex = 0;
    editor.textContent = 'Dear sir,';
    document.body.append(editor);
    editor.focus();
    document.getSelection()!.setBaseAndExtent(editor.firstChild!, 5, editor.firstChild!, 9);
    fixture.componentInstance.mounted.set(true);
    await settle(fixture);
    await nextFrame();
    // A press on one of the dialog's buttons takes the selection with it.
    document.getSelection()!.removeAllRanges();
    fixture.componentInstance.mounted.set(false);
    await settle(fixture);
    expect(document.activeElement).toBe(editor);
    expect(document.getSelection()!.toString()).toBe('sir,');
    editor.remove();
  });

  it('hands focus back to the opener when the dialog is destroyed', async () => {
    const { fixture } = mount(Dialog);
    fixture.componentInstance.mounted.set(false);
    await settle(fixture);
    opener().focus();
    fixture.componentInstance.mounted.set(true);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(byText('Cancel'));

    fixture.componentInstance.mounted.set(false);
    await settle(fixture);
    expect(document.activeElement).toBe(opener());
  });

  it('a surface that stays mounted takes focus on the open edge and returns it on the close edge', async () => {
    const { fixture } = mount(Kept);
    await settle(fixture);
    opener().focus();
    await nextFrame();
    // Closed, it takes nothing.
    expect(document.activeElement).toBe(opener());

    fixture.componentInstance.open.set(true);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(box());

    fixture.componentInstance.open.set(false);
    await settle(fixture);
    expect(document.activeElement).toBe(opener());
  });

  it('a surface that stays mounted keeps Tab inside only while it is open', async () => {
    const { fixture } = mount(Kept);
    await settle(fixture);
    const inside = byText('Inside');
    inside.focus();
    // Closed: the one stop is first and last, and Tab is still the browser's.
    expect(pressKey('Tab', inside).defaultPrevented).toBe(false);

    fixture.componentInstance.open.set(true);
    await settle(fixture);
    await nextFrame();
    expect(pressKey('Tab', inside).defaultPrevented).toBe(true);
  });

  it('does not move focus after a close that comes before the frame', async () => {
    const { fixture } = mount(Kept);
    await settle(fixture);
    opener().focus();
    fixture.componentInstance.open.set(true);
    await settle(fixture);
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    await nextFrame();
    expect(document.activeElement).toBe(opener());
  });

  it('does not hand focus to an opener that has left the document', async () => {
    const { fixture } = mount(Kept);
    await settle(fixture);
    const gone = document.createElement('button');
    document.body.appendChild(gone);
    gone.focus();
    fixture.componentInstance.open.set(true);
    await settle(fixture);
    await nextFrame();
    gone.remove();
    const inside = byText('Inside');
    inside.focus();
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    expect(document.activeElement).toBe(inside);
  });

  it('mints a new id on every call', () => {
    const first = mintDialogId();
    const second = mintDialogId();
    expect(first).toMatch(/^qt-dialog-\d+$/);
    expect(second).not.toBe(first);
  });
});

/** The same dialog with no marked control. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocus],
  template: `
    <div role="dialog" aria-label="Test dialog" tabindex="-1" qtDialogFocus>
      <button type="button">First</button>
      <button type="button">Cancel</button>
    </div>
  `,
})
class Unmarked {}

/** The marked control is disabled, so it cannot take focus. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocus],
  template: `
    <div role="dialog" aria-label="Test dialog" tabindex="-1" qtDialogFocus>
      <button type="button">First</button>
      <button type="button" data-autofocus="" disabled>Cancel</button>
    </div>
  `,
})
class DisabledCancel {}
