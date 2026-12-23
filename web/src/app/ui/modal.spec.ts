import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, nextFrame, pressKey, pressMouse, settle } from '../testing/dom';
import { Modal, ModalFooter, ModalHeaderActions, ModalTitle } from './modal';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, ModalHeaderActions, ModalTitle],
  template: `
    <div class="qt-workspace" data-testid="workspace">
      <button type="button" data-testid="opener" (click)="open.set(true)">Open</button>
      <qt-modal
        [open]="open()"
        [title]="title()"
        [subtitle]="subtitle()"
        [role]="role()"
        [busy]="busy()"
        [dirty]="dirty()"
        [headerless]="headerless()"
        [showCloseButton]="true"
        [closeOnClickOutside]="closeOnClickOutside()"
        [bodyClass]="bodyClass()"
        testId="the-dialog"
        (closed)="closes.set(closes() + 1)"
      >
        @if (headerless()) {
          <qt-modal-title>Drawn by the body</qt-modal-title>
        }
        <button type="button">Inside</button>
        @if (withFooter()) {
          <ng-container qtModalFooter><button type="button">Save</button></ng-container>
        }
      </qt-modal>
    </div>
  `,
})
class Host {
  readonly open = signal(true);
  readonly title = signal('Edit Profile');
  readonly subtitle = signal('');
  readonly role = signal<'dialog' | 'alertdialog'>('dialog');
  readonly busy = signal(false);
  readonly dirty = signal(false);
  readonly headerless = signal(false);
  readonly closeOnClickOutside = signal(true);
  readonly bodyClass = signal('qt-dialog-body-default flex-1 overflow-y-auto');
  readonly withFooter = signal(true);
  readonly closes = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal],
  template: `
    <qt-modal title="Picker" (closed)="outer.set(outer() + 1)">
      <button type="button">Outer button</button>
    </qt-modal>
    <qt-modal [open]="inner()" title="Move to" (closed)="innerCloses.set(innerCloses() + 1)">
      <button type="button">Inner option</button>
    </qt-modal>
    @if (confirmation()) {
      <div role="alertdialog" aria-label="Delete it?">Delete it?</div>
    }
  `,
})
class Stack {
  readonly inner = signal(true);
  readonly confirmation = signal(false);
  readonly outer = signal(0);
  readonly innerCloses = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal],
  template: `
    @if (mounted()) {
      <qt-modal [open]="parent()" title="Parent">
        <button type="button">Parent button</button>
        <qt-modal [open]="child()" title="Child">
          <button type="button">Child button</button>
          <qt-modal [open]="grandchild()" title="Grandchild"><button type="button">Grandchild button</button></qt-modal>
        </qt-modal>
      </qt-modal>
    }
  `,
})
class Nested {
  readonly mounted = signal(true);
  readonly parent = signal(true);
  readonly child = signal(true);
  readonly grandchild = signal(false);
}

const dialog = () => document.querySelector<HTMLElement>('[data-testid="the-dialog"]');
const overlayTitles = () =>
  [...document.querySelectorAll('.qt-dialog-overlay')].map((overlay) => overlay.querySelector('.qt-dialog-title')?.textContent?.trim());

describe('qt-modal', () => {
  afterEach(() => clearBody());

  describe('the shell', () => {
    it('is placed on the window, outside the isolated workspace', async () => {
      const { fixture, element } = mount(Host);
      await settle(fixture);
      const overlay = document.querySelector('.qt-dialog-overlay');
      expect(overlay).not.toBeNull();
      expect(overlay?.parentElement).toBe(document.body);
      expect(element.querySelector('[data-testid="workspace"]')?.contains(overlay ?? null)).toBe(false);
      expect(overlay?.hasAttribute('data-qt-window-layer')).toBe(true);
      expect(dialog()?.hasAttribute('data-qt-modal')).toBe(true);
      expect(dialog()?.getAttribute('aria-modal')).toBe('true');
    });

    it('is labelled by its title and described by its subtitle', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.subtitle.set('Step 1 of 3');
      await settle(fixture);
      const labelledBy = dialog()?.getAttribute('aria-labelledby') ?? '';
      const describedBy = dialog()?.getAttribute('aria-describedby') ?? '';
      expect(document.getElementById(labelledBy)?.textContent).toBe('Edit Profile');
      expect(document.getElementById(labelledBy)?.className).toBe('qt-dialog-title');
      expect(document.getElementById(describedBy)?.textContent).toBe('Step 1 of 3');
      expect(document.getElementById(describedBy)?.className).toBe('qt-dialog-description');
    });

    it('has no description without a subtitle', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(dialog()?.hasAttribute('aria-describedby')).toBe(false);
    });

    it('takes role="alertdialog" for destructive confirms', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.role.set('alertdialog');
      await settle(fixture);
      expect(dialog()?.getAttribute('role')).toBe('alertdialog');
    });

    it('keeps role and title off its own host element', async () => {
      const { fixture } = mount(Stack);
      await settle(fixture);
      for (const host of document.querySelectorAll('qt-modal')) {
        expect(host.hasAttribute('role')).toBe(false);
        expect(host.hasAttribute('title')).toBe(false);
      }
    });

    it('a headerless modal is named by its modal title', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.headerless.set(true);
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-header')).toBeNull();
      const labelledBy = dialog()?.getAttribute('aria-labelledby') ?? '';
      expect(document.getElementById(labelledBy)?.textContent).toBe('Drawn by the body');
      expect(document.getElementById(labelledBy)?.tagName).toBe('H2');
    });

    it('draws nothing while closed, and removes the overlay when it closes', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(document.querySelectorAll('.qt-dialog-overlay')).toHaveLength(1);
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-overlay')).toBeNull();
    });

    it('while busy, Escape, the backdrop and the close button do nothing', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.busy.set(true);
      await settle(fixture);
      expect(dialog()?.getAttribute('aria-busy')).toBe('true');
      pressKey('Escape', document.body);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      const close = document.querySelector<HTMLButtonElement>('.qt-dialog-close')!;
      expect(close.disabled).toBe(true);
      close.click();
      expect(fixture.componentInstance.closes()).toBe(0);
    });

    it('closeOnClickOutside off keeps Escape working', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.closeOnClickOutside.set(false);
      await settle(fixture);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      expect(fixture.componentInstance.closes()).toBe(0);
      pressKey('Escape', document.body);
      expect(fixture.componentInstance.closes()).toBe(1);
    });

    it('alone, it closes on Escape, on a backdrop press and on the close button', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      pressKey('Escape', document.body);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      document.querySelector<HTMLButtonElement>('.qt-dialog-close')!.click();
      expect(fixture.componentInstance.closes()).toBe(3);
    });

    it('a press inside the dialog is not outside it', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      pressMouse(byText('Inside'));
      expect(fixture.componentInstance.closes()).toBe(0);
    });
  });

  describe('the theme hooks', () => {
    it('gives an unconfigured body and footer the hook and the default look', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const body = document.querySelector('.qt-dialog-body')!;
      expect([...body.classList].sort()).toEqual(['flex-1', 'overflow-y-auto', 'qt-dialog-body', 'qt-dialog-body-default']);
      const footer = document.querySelector('.qt-dialog-footer')!;
      expect([...footer.classList].sort()).toEqual(['qt-dialog-footer', 'qt-dialog-footer-default']);
      expect(footer.textContent).toContain('Save');
      expect(dialog()?.className).toContain('qt-dialog qt-dialog-max-height flex flex-col');
      expect(dialog()?.className).toContain('max-w-lg');
    });

    it('keeps the hook but drops the default look when the caller lays out its own', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.bodyClass.set('flex flex-1 min-h-0');
      await settle(fixture);
      const body = document.querySelector('.qt-dialog-body')!;
      expect(body.classList.contains('qt-dialog-body')).toBe(true);
      expect(body.classList.contains('qt-dialog-body-default')).toBe(false);
    });

    it('an empty body class still leaves the hook, and no footer content draws no footer', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.bodyClass.set('');
      fixture.componentInstance.withFooter.set(false);
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-body')?.className.trim()).toBe('qt-dialog-body');
      expect(document.querySelector('.qt-dialog-footer')).toBeNull();
    });
  });

  describe('focus', () => {
    it('takes focus when it opens, traps Tab, and hands focus back to the opener', async () => {
      const { fixture, element } = mount(Host);
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      const opener = element.querySelector<HTMLButtonElement>('[data-testid="opener"]')!;
      opener.focus();
      opener.click();
      await settle(fixture);
      await nextFrame();
      expect(document.activeElement).toBe(dialog());

      const stops = [...dialog()!.querySelectorAll<HTMLElement>('button')];
      stops[stops.length - 1]!.focus();
      const forward = pressKey('Tab');
      expect(forward.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(stops[0]);
      const backward = pressKey('Tab', stops[0], { shiftKey: true });
      expect(backward.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(stops[stops.length - 1]);

      fixture.componentInstance.open.set(false);
      await settle(fixture);
      expect(document.activeElement).toBe(opener);
    });
  });

  describe('layering', () => {
    it('a press inside a dialog over it does not close the modal beneath', async () => {
      const { fixture } = mount(Stack);
      await settle(fixture);
      pressMouse(byText('Inner option'));
      expect(fixture.componentInstance.outer()).toBe(0);
      expect(fixture.componentInstance.innerCloses()).toBe(0);
    });

    it('Escape with focus in the dialog on top closes only that one', async () => {
      const { fixture } = mount(Stack);
      await settle(fixture);
      const option = byText('Inner option');
      option.focus();
      pressKey('Escape', option);
      expect(fixture.componentInstance.innerCloses()).toBe(1);
      expect(fixture.componentInstance.outer()).toBe(0);
    });

    it('Escape closes only the topmost, even before focus moves into it', async () => {
      const { fixture } = mount(Stack);
      await settle(fixture);
      const outerButton = byText('Outer button');
      outerButton.focus();
      pressKey('Escape', outerButton);
      expect(fixture.componentInstance.innerCloses()).toBe(1);
      expect(fixture.componentInstance.outer()).toBe(0);
    });

    it('a backdrop press with a dialog over it closes only the one on top', async () => {
      const { fixture } = mount(Stack);
      await settle(fixture);
      const overlays = document.querySelectorAll('.qt-dialog-overlay');
      pressMouse(overlays[overlays.length - 1]!);
      expect(fixture.componentInstance.innerCloses()).toBe(1);
      expect(fixture.componentInstance.outer()).toBe(0);
    });

    it('an open confirmation owns Escape even without focus', async () => {
      const { fixture } = mount(Stack);
      fixture.componentInstance.inner.set(false);
      fixture.componentInstance.confirmation.set(true);
      await settle(fixture);
      pressKey('Escape', byText('Outer button'));
      expect(fixture.componentInstance.outer()).toBe(0);
    });
  });

  describe('nested modals', () => {
    it('puts a child opened with its parent above the parent', async () => {
      const { fixture } = mount(Nested);
      await settle(fixture);
      expect(overlayTitles()).toEqual(['Parent', 'Child']);
    });

    it('orders three levels mounted at once', async () => {
      const { fixture } = mount(Nested);
      fixture.componentInstance.mounted.set(false);
      await settle(fixture);
      fixture.componentInstance.grandchild.set(true);
      fixture.componentInstance.mounted.set(true);
      await settle(fixture);
      expect(overlayTitles()).toEqual(['Parent', 'Child', 'Grandchild']);
    });

    it('keeps a nested child on top after the parent is hidden and shown', async () => {
      const { fixture } = mount(Nested);
      await settle(fixture);
      fixture.componentInstance.parent.set(false);
      await settle(fixture);
      fixture.componentInstance.parent.set(true);
      await settle(fixture);
      expect(overlayTitles()).toEqual(['Parent', 'Child']);
    });

    it('closing the parent takes the nested child with it cleanly', async () => {
      const { fixture } = mount(Nested);
      await settle(fixture);
      fixture.componentInstance.mounted.set(false);
      await settle(fixture);
      expect(document.querySelectorAll('.qt-dialog-overlay')).toHaveLength(0);
    });
  });

  describe('the dirty guard (#516)', () => {
    const question = () => document.querySelector<HTMLElement>('.qt-dialog[role="alertdialog"]');

    async function askToClose(): Promise<ReturnType<typeof mount<Host>>> {
      const mounted = mount(Host);
      mounted.fixture.componentInstance.dirty.set(true);
      await settle(mounted.fixture);
      byText('Inside').focus();
      pressKey('Escape');
      await vi.waitFor(() => expect(question()).not.toBeNull());
      await settle(mounted.fixture);
      return mounted;
    }

    it('asks when the words are newer than the last redraw, and leaves a press outside alone', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      byText('Inside').focus();
      // Not settled: the template still binds the old value.
      fixture.componentInstance.dirty.set(true);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      expect(fixture.componentInstance.closes()).toBe(0);
      fixture.componentInstance.dirty.set(false);
      await settle(fixture);
      fixture.componentInstance.dirty.set(true);
      pressKey('Escape');
      expect(fixture.componentInstance.closes()).toBe(0);
      await vi.waitFor(() => expect(question()).not.toBeNull());
    });

    it('ignores a backdrop press while dirty', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.dirty.set(true);
      await settle(fixture);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      await settle(fixture);
      expect(fixture.componentInstance.closes()).toBe(0);
      expect(question()).toBeNull();
    });

    it('Escape asks "Discard changes" / "Keep editing" before closing', async () => {
      const { fixture } = await askToClose();
      expect(question()?.textContent).toContain('There are changes here not yet saved.');
      expect(byText('Discard changes', question()!).className).toContain('qt-button-destructive');
      expect(byText('Keep editing', question()!)).toBeTruthy();
      expect(fixture.componentInstance.closes()).toBe(0);
    });

    it('Keep editing leaves the dialog open with focus inside it', async () => {
      const { fixture } = await askToClose();
      byText('Keep editing', question()!).click();
      await vi.waitFor(() => expect(question()).toBeNull());
      await settle(fixture);
      expect(fixture.componentInstance.closes()).toBe(0);
      expect(dialog()?.contains(document.activeElement)).toBe(true);
    });

    it('Discard changes closes', async () => {
      const { fixture } = await askToClose();
      byText('Discard changes', question()!).click();
      await vi.waitFor(() => expect(fixture.componentInstance.closes()).toBe(1));
    });

    it('a second Escape while the question is open answers the question, not the dialog', async () => {
      const { fixture } = await askToClose();
      await nextFrame();
      pressKey('Escape');
      await vi.waitFor(() => expect(question()).toBeNull());
      await settle(fixture);
      expect(fixture.componentInstance.closes()).toBe(0);
      expect(dialog()).not.toBeNull();
    });

    it('busy wins: nothing closes and nothing asks', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.dirty.set(true);
      fixture.componentInstance.busy.set(true);
      await settle(fixture);
      pressKey('Escape', document.body);
      await settle(fixture);
      expect(question()).toBeNull();
      expect(fixture.componentInstance.closes()).toBe(0);
    });
  });
});
