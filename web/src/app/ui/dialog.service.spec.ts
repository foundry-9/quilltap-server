import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import type { PaneId } from '@/lib/workspace/types';

import { byText, clearBody, mount, nextFrame, pressKey, pressMouse, settle } from '../testing/dom';
import { PaneDialogHost } from './dialog-layer';
import { DialogService, IMPERATIVE_DIALOG_ATTR } from './dialog.service';

/** A page outside the workspace: no pane, no dialog host. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button type="button" data-testid="asker">Ask</button>`,
})
class Page {}

/** The workspace as the dialogs see it: a rail, two panes' views and each pane's dialog host. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PaneDialogHost],
  template: `
    <div data-testid="rail"><button type="button" data-testid="in-rail">Rail</button></div>
    <div data-qt-workspace-pane="left"><button type="button" data-testid="in-left">Left view</button></div>
    <qt-pane-dialog-host [pane]="'left'" [column]="1" [focused]="focused() === 'left'" />
    @if (split()) {
      <div data-qt-workspace-pane="right"><button type="button" data-testid="in-right">Right view</button></div>
      <qt-pane-dialog-host [pane]="'right'" [column]="3" [focused]="focused() === 'right'" [drawn]="rightDrawn()" />
    }
    @if (windowDialog()) {
      <div role="dialog" aria-label="Console"><button type="button" data-testid="in-console">Console</button></div>
    }
    @if (viewer()) {
      <div data-qt-window-layer="" data-testid="viewer"></div>
    }
  `,
})
class Workspace {
  readonly split = signal(true);
  readonly focused = signal<PaneId>('left');
  readonly rightDrawn = signal(true);
  readonly windowDialog = signal(false);
  readonly viewer = signal(false);
}

const at = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const mounts = () => [...document.querySelectorAll<HTMLElement>(`[${IMPERATIVE_DIALOG_ATTR}]`)];
const alertBox = () => document.querySelector<HTMLElement>('.qt-dialog[role="alertdialog"]');
const promptBox = () => document.querySelector<HTMLElement>('.qt-dialog[role="dialog"]');
const overlay = () => document.querySelector<HTMLElement>('.qt-dialog-overlay');
const paneHost = (pane: PaneId) =>
  document.querySelector<HTMLElement>(`[data-qt-dialog-host][data-qt-workspace-pane="${pane}"]`)!;
const buttonLabels = (root: HTMLElement | null) =>
  [...(root?.querySelectorAll('button') ?? [])].map((button) => button.textContent?.trim());
const nameOf = (box: HTMLElement | null) =>
  document.getElementById(box?.getAttribute('aria-labelledby') ?? '')?.textContent;

/** Blur whatever holds focus, so no pane is the asker. */
function focusNowhere(): void {
  (document.activeElement as HTMLElement | null)?.blur();
}

describe('DialogService', () => {
  let service: DialogService;

  async function page(): Promise<ComponentFixture<Page>> {
    const { fixture } = mount(Page);
    await settle(fixture);
    service = TestBed.inject(DialogService);
    return fixture;
  }

  async function workspace(): Promise<ComponentFixture<Workspace>> {
    const { fixture } = mount(Workspace);
    await settle(fixture);
    service = TestBed.inject(DialogService);
    return fixture;
  }

  /** Wait until the summoned dialog is drawn and placed. */
  async function drawn(fixture: ComponentFixture<unknown>, box: () => HTMLElement | null = alertBox): Promise<HTMLElement> {
    await settle(fixture);
    await vi.waitFor(() => expect(box()).not.toBeNull());
    return box()!;
  }

  afterEach(() => clearBody());

  describe('alert', () => {
    it('mounts one element of its own on the window and draws the dialog from it', async () => {
      const fixture = await page();
      void service.alert('Test message');
      const box = await drawn(fixture);

      expect(mounts()).toHaveLength(1);
      expect(mounts()[0]!.getAttribute(IMPERATIVE_DIALOG_ATTR)).toBe('alert');
      expect(mounts()[0]!.parentElement).toBe(document.body);
      // The deliberate departure from React: no invalid ARIA role on the mount.
      expect(mounts()[0]!.hasAttribute('role')).toBe(false);
      expect(document.querySelectorAll('.qt-dialog-overlay')).toHaveLength(1);
      expect(nameOf(box)).toBe('Test message');
    });

    it.each([
      ['empty', ''],
      ['long', 'A'.repeat(1000)],
      ['special-character', '<script>alert("xss")</script>\n\t"quotes"'],
    ])('passes %s messages through to the dialog as text', async (_label, message) => {
      const fixture = await page();
      void service.alert(message);
      const box = await drawn(fixture);
      expect(nameOf(box)).toBe(message);
      expect(box.querySelector('script')).toBeNull();
    });

    it('unmounts and removes its element when the dialog closes, resolving with the label', async () => {
      const fixture = await page();
      const result = service.alert('Bye', ['OK']);
      const box = await drawn(fixture);
      byText('OK', box).click();

      await expect(result).resolves.toBe('OK');
      expect(mounts()).toHaveLength(0);
      expect(overlay()).toBeNull();
      expect(alertBox()).toBeNull();
    });

    it('with no buttons draws Close, primary, and a Copy button for the message', async () => {
      const fixture = await page();
      const result = service.alert('The export is ready.');
      const box = await drawn(fixture);
      expect(buttonLabels(box)).toEqual(['📋 Copy', 'Close']);
      expect(byText('📋 Copy', box).className).toBe('qt-copy-button');
      expect([...byText('Close', box).classList].sort()).toEqual(['qt-button', 'qt-button-primary']);
      byText('Close', box).click();
      await expect(result).resolves.toBe('Close');
    });

    it('with an empty list of buttons draws Close and Copy too', async () => {
      const fixture = await page();
      void service.alert('The export is ready.', []);
      expect(buttonLabels(await drawn(fixture))).toEqual(['📋 Copy', 'Close']);
    });

    it('draws the given buttons, the last one primary, and no Copy', async () => {
      const fixture = await page();
      const result = service.alert('Which one?', ['Skip', 'Later', 'Now']);
      const box = await drawn(fixture);
      expect(buttonLabels(box)).toEqual(['Skip', 'Later', 'Now']);
      expect([...byText('Skip', box).classList].sort()).toEqual(['qt-button', 'qt-button-secondary']);
      expect([...byText('Later', box).classList].sort()).toEqual(['qt-button', 'qt-button-secondary']);
      expect([...byText('Now', box).classList].sort()).toEqual(['qt-button', 'qt-button-primary']);
      byText('Later', box).click();
      await expect(result).resolves.toBe('Later');
    });

    it('Copy puts the message on the clipboard and leaves the dialog open', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      try {
        const fixture = await page();
        void service.alert('The export is ready.');
        const box = await drawn(fixture);
        byText('📋 Copy', box).click();
        expect(writeText).toHaveBeenCalledWith('The export is ready.');
        expect(alertBox()).not.toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('resolves with nothing on Escape', async () => {
      const fixture = await page();
      const result = service.alert('Dismiss me');
      await drawn(fixture);
      pressKey('Escape', document.body);
      await expect(result).resolves.toBeUndefined();
      expect(mounts()).toHaveLength(0);
    });

    it('resolves with nothing on a backdrop press', async () => {
      const fixture = await page();
      const result = service.alert('Dismiss me');
      await drawn(fixture);
      pressMouse(overlay()!);
      await expect(result).resolves.toBeUndefined();
    });

    it('is an alert dialog on the lightbox layer, named by its message, with no header', async () => {
      const fixture = await page();
      void service.alert('Line one\nLine two');
      const box = await drawn(fixture);
      expect(box.getAttribute('aria-modal')).toBe('true');
      expect(box.classList.contains('p-6')).toBe(true);
      expect(overlay()?.classList.contains('z-[100]')).toBe(true);
      expect(box.querySelector('.qt-dialog-header')).toBeNull();
      const title = document.getElementById(box.getAttribute('aria-labelledby') ?? '')!;
      expect(title.tagName).toBe('H2');
      expect([...title.classList].sort()).toEqual(['break-words', 'font-normal', 'qt-text', 'text-sm', 'whitespace-pre-wrap']);
      expect(title.parentElement?.closest('div')?.className).toBe('qt-dialog-body qt-dialog-body-default !px-0 !py-0 mb-6');
      expect([...box.querySelector(':scope > .qt-dialog-body')!.classList].sort()).toEqual(['overflow-y-auto', 'qt-dialog-body']);
      expect(box.querySelector('.qt-dialog-footer')).toBeNull();
      expect(byText('Close', box).parentElement?.className).toBe('flex gap-3 justify-end');
    });

    it('hands focus back to what held it when it closes', async () => {
      const fixture = await page();
      at('asker').focus();
      const result = service.alert('Noted?', ['OK']);
      const box = await drawn(fixture);
      await nextFrame();
      expect(box.contains(document.activeElement)).toBe(true);
      byText('OK', box).click();
      await result;
      expect(document.activeElement).toBe(at('asker'));
    });

    it('a second dialog asked over the first is on top and answers first', async () => {
      const fixture = await page();
      const first = service.alert('First', ['OK']);
      await drawn(fixture);
      const second = service.alert('Second', ['OK']);
      await settle(fixture);
      await vi.waitFor(() => expect(document.querySelectorAll('.qt-dialog-overlay')).toHaveLength(2));
      const overlays = [...document.querySelectorAll<HTMLElement>('.qt-dialog-overlay')];
      expect(overlays.map((element) => element.querySelector('h2')?.textContent)).toEqual(['First', 'Second']);

      pressKey('Escape', document.body);
      await expect(second).resolves.toBeUndefined();
      await settle(fixture);
      expect(document.querySelectorAll('.qt-dialog-overlay')).toHaveLength(1);
      byText('OK').click();
      await expect(first).resolves.toBe('OK');
    });
  });

  describe('confirm with options', () => {
    async function ask(tone?: 'danger' | 'default') {
      const fixture = await page();
      const result = service.confirm({
        body: 'This chat and its messages go for good.',
        confirmLabel: 'Delete chat',
        tone,
      });
      const dialog = await drawn(fixture);
      return { fixture, result, dialog };
    }

    it('danger tone draws the verb red, Cancel beside it, and focuses Cancel', async () => {
      const { result, dialog } = await ask('danger');
      expect(nameOf(dialog)).toBe('This chat and its messages go for good.');
      const verb = byText('Delete chat', dialog);
      const cancel = byText('Cancel', dialog);
      expect(verb.className).toBe('qt-button-destructive');
      expect(cancel.className).toBe('qt-button-secondary');
      expect(buttonLabels(dialog)).toEqual(['Cancel', 'Delete chat']);
      await nextFrame();
      expect(document.activeElement).toBe(cancel);

      cancel.click();
      await expect(result).resolves.toBe(false);
    });

    it('danger tone resolves false on Escape', async () => {
      const { fixture, result } = await ask('danger');
      pressKey('Escape', document.body);
      await expect(result).resolves.toBe(false);
      await settle(fixture);
      expect(alertBox()).toBeNull();
    });

    it('resolves false on a backdrop press', async () => {
      const { result } = await ask('danger');
      pressMouse(overlay()!);
      await expect(result).resolves.toBe(false);
    });

    it('resolves true only on the verb', async () => {
      const { result, dialog } = await ask('danger');
      byText('Delete chat', dialog).click();
      await expect(result).resolves.toBe(true);
      expect(mounts()).toHaveLength(0);
    });

    it('default tone names the verb but keeps it the primary colour', async () => {
      const { result, dialog } = await ask();
      const verb = byText('Delete chat', dialog);
      expect(verb.classList.contains('qt-button-primary')).toBe(true);
      expect(verb.classList.contains('qt-button-destructive')).toBe(false);
      expect(byText('Cancel', dialog).classList.contains('qt-button-secondary')).toBe(true);
      expect(buttonLabels(dialog)).toEqual(['Cancel', 'Delete chat']);
      byText('Cancel', dialog).click();
      await expect(result).resolves.toBe(false);
    });

    it('draws no Copy button, in either tone', async () => {
      const { dialog } = await ask();
      expect(dialog.querySelector('.qt-copy-button')).toBeNull();
    });

    it('takes its own label for Cancel', async () => {
      const fixture = await page();
      const result = service.confirm({
        body: 'There are changes here not yet saved.',
        confirmLabel: 'Discard changes',
        cancelLabel: 'Keep editing',
        tone: 'danger',
      });
      const dialog = await drawn(fixture);
      expect(buttonLabels(dialog)).toEqual(['Keep editing', 'Discard changes']);
      await nextFrame();
      expect(document.activeElement).toBe(byText('Keep editing', dialog));
      byText('Keep editing', dialog).click();
      await expect(result).resolves.toBe(false);
    });

    it('the string form is unchanged: Cancel and Confirm', async () => {
      const fixture = await page();
      const result = service.confirm('Carry on?');
      const dialog = await drawn(fixture);
      expect(nameOf(dialog)).toBe('Carry on?');
      expect(buttonLabels(dialog)).toEqual(['Cancel', 'Confirm']);
      byText('Confirm', dialog).click();
      await expect(result).resolves.toBe(true);
    });

    it('the string form resolves false on Cancel and on Escape', async () => {
      const fixture = await page();
      const cancelled = service.confirm('Carry on?');
      byText('Cancel', await drawn(fixture)).click();
      await expect(cancelled).resolves.toBe(false);

      const escaped = service.confirm('Carry on?');
      await drawn(fixture);
      pressKey('Escape', document.body);
      await expect(escaped).resolves.toBe(false);
    });
  });

  describe('prompt', () => {
    const field = () => promptBox()?.querySelector<HTMLInputElement>('input') ?? null;

    function type(text: string): void {
      const input = field()!;
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    it('draws a message, one text field, Cancel and OK', async () => {
      const fixture = await page();
      void service.prompt('Name the new folder');
      const box = await drawn(fixture, promptBox);

      expect(mounts()).toHaveLength(1);
      expect(mounts()[0]!.getAttribute(IMPERATIVE_DIALOG_ATTR)).toBe('prompt');
      expect(mounts()[0]!.hasAttribute('role')).toBe(false);
      expect(nameOf(box)).toBe('Name the new folder');
      expect([...box.classList].sort()).toEqual(
        ['flex', 'flex-col', 'max-w-lg', 'min-w-[20rem]', 'p-6', 'qt-dialog', 'qt-dialog-max-height'].sort(),
      );
      expect(overlay()?.classList.contains('z-[100]')).toBe(true);
      expect(field()?.type).toBe('text');
      expect(field()?.className).toBe('qt-input w-full mb-6');
      expect(field()?.getAttribute('aria-label')).toBe('Name the new folder');
      expect(field()?.value).toBe('');
      expect(buttonLabels(box)).toEqual(['Cancel', 'OK']);
      expect(byText('Cancel', box).className).toBe('qt-button qt-button-secondary');
      expect((byText('Cancel', box) as HTMLButtonElement).type).toBe('button');
      expect(byText('OK', box).className).toBe('qt-button qt-button-primary');
      expect((byText('OK', box) as HTMLButtonElement).type).toBe('submit');
      const title = document.getElementById(box.getAttribute('aria-labelledby') ?? '')!;
      expect([...title.classList].sort()).toEqual(['break-words', 'font-normal', 'qt-text', 'text-sm', 'whitespace-pre-wrap']);
      expect(title.parentElement?.closest('div')?.className).toBe('qt-dialog-body qt-dialog-body-default !px-0 !py-0 mb-4');
      expect(box.querySelector('form')?.contains(field())).toBe(true);
    });

    it('focuses the field and selects the default value', async () => {
      const fixture = await page();
      void service.prompt('Rename the chat', 'A wet afternoon');
      await drawn(fixture, promptBox);
      const input = field()!;
      expect(input.value).toBe('A wet afternoon');
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe('A wet afternoon'.length);
      // The dialog's own focus, a frame later, leaves the field alone.
      await nextFrame();
      expect(document.activeElement).toBe(input);
    });

    it('hands focus back to what held it when it closes', async () => {
      const fixture = await page();
      at('asker').focus();
      const result = service.prompt('Name the new folder');
      await drawn(fixture, promptBox);
      await nextFrame();
      expect(document.activeElement).toBe(field());
      pressKey('Escape');
      await result;
      expect(document.activeElement).toBe(at('asker'));
    });

    it('resolves with the entered text on OK', async () => {
      const fixture = await page();
      const result = service.prompt('Name the new folder');
      const box = await drawn(fixture, promptBox);
      type('Letters from Ottoline');
      byText('OK', box).click();
      await expect(result).resolves.toBe('Letters from Ottoline');
      expect(mounts()).toHaveLength(0);
      expect(overlay()).toBeNull();
    });

    it('Enter in the field submits', async () => {
      const fixture = await page();
      const result = service.prompt('Name the new folder', 'Drafts');
      const box = await drawn(fixture, promptBox);
      type('Drafts, second pass');
      // Enter in a form's only text field submits the form.
      const submit = new Event('submit', { bubbles: true, cancelable: true });
      box.querySelector('form')!.dispatchEvent(submit);
      expect(submit.defaultPrevented).toBe(true);
      await expect(result).resolves.toBe('Drafts, second pass');
    });

    it('resolves with the default value when it is confirmed untouched', async () => {
      const fixture = await page();
      const result = service.prompt('Rename the chat', 'A wet afternoon');
      byText('OK', await drawn(fixture, promptBox)).click();
      await expect(result).resolves.toBe('A wet afternoon');
    });

    it('resolves with an empty string when nothing is typed', async () => {
      const fixture = await page();
      const result = service.prompt('Name the new folder');
      byText('OK', await drawn(fixture, promptBox)).click();
      await expect(result).resolves.toBe('');
    });

    it('resolves with nothing on Cancel, whatever was typed', async () => {
      const fixture = await page();
      const result = service.prompt('Name the new folder');
      const box = await drawn(fixture, promptBox);
      type('Never mind');
      byText('Cancel', box).click();
      await expect(result).resolves.toBeUndefined();
    });

    it('resolves with nothing on Escape, without asking about the typed text', async () => {
      const fixture = await page();
      const result = service.prompt('Name the new folder');
      await drawn(fixture, promptBox);
      type('Never mind');
      await settle(fixture);
      pressKey('Escape');
      await expect(result).resolves.toBeUndefined();
      expect(alertBox()).toBeNull();
    });

    it('resolves with nothing on a backdrop press', async () => {
      const fixture = await page();
      const result = service.prompt('Name the new folder');
      await drawn(fixture, promptBox);
      pressMouse(overlay()!);
      await expect(result).resolves.toBeUndefined();
    });
  });

  describe('placement (#645)', () => {
    it('outside the workspace it is placed on the window', async () => {
      const fixture = await page();
      void service.confirm('Carry on?');
      await drawn(fixture);
      expect(overlay()?.parentElement).toBe(document.body);
      expect(overlay()?.hasAttribute('data-qt-window-layer')).toBe(true);
    });

    it('lands in the dialog host of the pane that asked', async () => {
      const fixture = await workspace();
      at('in-right').focus();
      const result = service.confirm('Carry on?');
      const asked = await drawn(fixture);
      expect(paneHost('right').contains(asked)).toBe(true);
      expect(overlay()?.parentElement).toBe(paneHost('right'));
      expect(overlay()?.hasAttribute('data-qt-window-layer')).toBe(false);
      // Its own element stays on the window; only the dialog is placed in the pane.
      expect(mounts()[0]!.parentElement).toBe(document.body);
      byText('Cancel', asked).click();
      await expect(result).resolves.toBe(false);
      expect(paneHost('right').children).toHaveLength(0);
    });

    it('asked from nowhere, it lands in the focused pane', async () => {
      const fixture = await workspace();
      focusNowhere();
      void service.confirm('From nowhere?');
      expect(paneHost('left').contains(await drawn(fixture))).toBe(true);
    });

    it('asked from the rail, it lands in the focused pane', async () => {
      const fixture = await workspace();
      fixture.componentInstance.focused.set('right');
      await settle(fixture);
      at('in-rail').focus();
      void service.alert('From the rail');
      expect(paneHost('right').contains(await drawn(fixture))).toBe(true);
    });

    it('the origin decides over the element holding focus', async () => {
      const fixture = await workspace();
      at('in-left').focus();
      void service.confirm({ body: 'Discard?', confirmLabel: 'Discard changes', tone: 'danger', origin: at('in-right') });
      expect(paneHost('right').contains(await drawn(fixture))).toBe(true);
    });

    it('a pane that is not drawn hands its confirmation to the focused pane', async () => {
      const fixture = await workspace();
      fixture.componentInstance.rightDrawn.set(false);
      await settle(fixture);
      void service.confirm({ body: 'Discard?', confirmLabel: 'Discard changes', origin: at('in-right') });
      expect(paneHost('left').contains(await drawn(fixture))).toBe(true);
    });

    it('asked from a dialog on the window, it opens on the window', async () => {
      const fixture = await workspace();
      fixture.componentInstance.windowDialog.set(true);
      await settle(fixture);
      at('in-console').focus();
      void service.confirm('Clear the console?');
      await drawn(fixture);
      expect(overlay()?.parentElement).toBe(document.body);
    });

    it('while a window-wide surface is open, it opens on the window above it', async () => {
      const fixture = await workspace();
      fixture.componentInstance.viewer.set(true);
      await settle(fixture);
      at('in-right').focus();
      void service.confirm('Delete this image?');
      await drawn(fixture);
      expect(overlay()?.parentElement).toBe(document.body);
    });

    it('in a pane, Escape answers it only while focus is in that pane', async () => {
      const fixture = await workspace();
      at('in-right').focus();
      const result = service.confirm('Carry on?');
      const asked = await drawn(fixture);
      await nextFrame();
      expect(asked.contains(document.activeElement)).toBe(true);

      at('in-rail').focus();
      pressKey('Escape');
      at('in-left').focus();
      pressKey('Escape');
      await settle(fixture);
      expect(alertBox()).toBe(asked);

      asked.focus();
      pressKey('Escape');
      await expect(result).resolves.toBe(false);
    });

    it('a confirmation answers false when its pane host is removed', async () => {
      const fixture = await workspace();
      at('in-right').focus();
      const answer = service.confirm('Carry on?');
      expect(paneHost('right').contains(await drawn(fixture))).toBe(true);

      fixture.componentInstance.split.set(false);
      await settle(fixture);
      await expect(answer).resolves.toBe(false);
      expect(alertBox()).toBeNull();
      expect(mounts()).toHaveLength(0);
    });

    it('a named confirmation answers false when its pane host is removed', async () => {
      const fixture = await workspace();
      const answer = service.confirm({ body: 'Discard?', confirmLabel: 'Discard changes', tone: 'danger', origin: at('in-right') });
      await drawn(fixture);
      fixture.componentInstance.split.set(false);
      await settle(fixture);
      await expect(answer).resolves.toBe(false);
    });

    it('an alert and a prompt answer nothing when their pane host is removed', async () => {
      const fixture = await workspace();
      at('in-right').focus();
      const alerted = service.alert('Noted?', ['OK']);
      await drawn(fixture);
      at('in-right').focus();
      const prompted = service.prompt('Name it');
      await drawn(fixture, promptBox);
      expect(paneHost('right').querySelectorAll('.qt-dialog-overlay')).toHaveLength(2);

      fixture.componentInstance.split.set(false);
      await settle(fixture);
      await expect(alerted).resolves.toBeUndefined();
      await expect(prompted).resolves.toBeUndefined();
      expect(mounts()).toHaveLength(0);
      expect(document.querySelector('.qt-dialog-overlay')).toBeNull();
    });

    it('a dialog in the other pane stays when a pane host is removed', async () => {
      const fixture = await workspace();
      at('in-left').focus();
      const kept = service.confirm('Carry on?');
      const asked = await drawn(fixture);
      fixture.componentInstance.split.set(false);
      await settle(fixture);
      await nextFrame();
      expect(alertBox()).toBe(asked);
      byText('Confirm', asked).click();
      await expect(kept).resolves.toBe(true);
    });
  });
});
