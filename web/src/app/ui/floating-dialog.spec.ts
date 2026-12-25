import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { clearBody, mount, nextFrame, pressKey, pressMouse, settle } from '../testing/dom';
import { WINDOW_DIALOG_SCOPE } from './dialog-layer';
import { FloatingDialog, FloatingDialogActions, type DialogGeometry } from './floating-dialog';
import { Modal } from './modal';

let scopeSeen: boolean | null = null;

/** Something inside the dialog that would open a dialog of its own. */
@Component({ selector: 'qt-test-scope-probe', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class ScopeProbe {
  constructor() {
    scopeSeen = inject(WINDOW_DIALOG_SCOPE);
  }
}

/**
 * A topmost floating dialog (the always-on Brahma Console) floats over
 * whatever modal is open. Using it must not dismiss that modal, and Escape
 * must close only the surface it was pressed in.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog, Modal],
  template: `
    <qt-modal title="A form" [dirty]="false" (closed)="modalCloses.set(modalCloses() + 1)">
      <input aria-label="form field" />
    </qt-modal>
    <qt-floating-dialog [open]="true" title="Console" storageKey="test:geo" topmost (closed)="dialogCloses.set(dialogCloses() + 1)">
      <textarea aria-label="console composer"></textarea>
    </qt-floating-dialog>
  `,
})
class Both {
  readonly modalCloses = signal(0);
  readonly dialogCloses = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog, FloatingDialogActions, ScopeProbe],
  template: `
    <button type="button" data-testid="opener" (click)="open.set(true)">Open</button>
    @if (mounted()) {
      <qt-floating-dialog
        [open]="open()"
        title="Help"
        storageKey="test:help-geo"
        [initialGeometry]="{ x: 100, y: 80, width: 400, height: 320 }"
        (closed)="closes.set(closes() + 1)"
        (geometryChanged)="record($event)"
      >
        <ng-container qtFloatingDialogActions><button type="button">New chat</button></ng-container>
        <qt-test-scope-probe />
        <button type="button">Inside</button>
      </qt-floating-dialog>
    }
  `,
})
class Solo {
  readonly mounted = signal(true);
  readonly open = signal(true);
  readonly closes = signal(0);
  readonly geometries = signal<DialogGeometry[]>([]);

  record(geometry: DialogGeometry): void {
    this.geometries.update((list) => [...list, geometry]);
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialog],
  template: `<qt-floating-dialog [open]="true" title="Help" storageKey="test:stored-geo"><p>Body</p></qt-floating-dialog>`,
})
class Stored {}

const floating = () => document.querySelector<HTMLElement>('.qt-floating-dialog') as HTMLElement;
const composer = () => document.querySelector('[aria-label="console composer"]') as HTMLElement;
const field = () => document.querySelector('[aria-label="form field"]') as HTMLElement;

describe('qt-floating-dialog', () => {
  let observed: Array<{ target: Element; callback: ResizeObserverCallback }> = [];

  beforeEach(() => {
    window.localStorage.clear();
    scopeSeen = null;
    observed = [];
    // jsdom has no ResizeObserver; the dialog only uses it to record its size.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          observed.push({ target, callback: this.callback });
        }
        unobserve() {}
        disconnect() {
          observed = observed.filter((entry) => entry.callback !== this.callback);
        }
      },
    );
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 900);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
    window.localStorage.clear();
  });

  describe('topmost', () => {
    it('carries the topmost class and the floating-layer marker', async () => {
      const { fixture } = mount(Both);
      await settle(fixture);
      const dialog = composer().closest('.qt-floating-dialog');
      expect(dialog?.classList.contains('qt-floating-dialog-topmost')).toBe(true);
      expect(dialog?.getAttribute('data-qt-floating-layer')).toBe('');
    });

    it('clicking inside it leaves the modal beneath open', async () => {
      const { fixture } = mount(Both);
      await settle(fixture);
      pressMouse(composer());
      expect(fixture.componentInstance.modalCloses()).toBe(0);
      expect(fixture.componentInstance.dialogCloses()).toBe(0);
    });

    it('Escape inside it closes only the dialog', async () => {
      const { fixture } = mount(Both);
      await settle(fixture);
      pressKey('Escape', composer());
      expect(fixture.componentInstance.dialogCloses()).toBe(1);
      expect(fixture.componentInstance.modalCloses()).toBe(0);
    });

    it('Escape in the modal closes only the modal', async () => {
      const { fixture } = mount(Both);
      await settle(fixture);
      pressKey('Escape', field());
      expect(fixture.componentInstance.modalCloses()).toBe(1);
      expect(fixture.componentInstance.dialogCloses()).toBe(0);
    });
  });

  describe('the shell', () => {
    it('is a non-modal dialog on the window, named by its title', async () => {
      const { fixture, element } = mount(Solo);
      await settle(fixture);
      const dialog = floating();
      expect(dialog.parentElement?.tagName).toBe('BODY');
      expect(element.contains(dialog)).toBe(false);
      expect(dialog.className).toBe('qt-floating-dialog');
      expect(dialog.hasAttribute('data-qt-floating-layer')).toBe(false);
      expect(dialog.getAttribute('role')).toBe('dialog');
      expect(dialog.getAttribute('aria-modal')).toBe('false');
      expect(dialog.getAttribute('tabindex')).toBe('-1');
      const title = dialog.querySelector('.qt-floating-dialog-title') as HTMLElement;
      expect(title.textContent).toBe('Help');
      expect(title.id).not.toBe('');
      expect(dialog.getAttribute('aria-labelledby')).toBe(title.id);
      expect(title.parentElement?.className).toBe('qt-floating-dialog-header');
      expect(document.querySelector('qt-floating-dialog')?.hasAttribute('title')).toBe(false);

      const actions = dialog.querySelector('.qt-floating-dialog-actions') as HTMLElement;
      const buttons = [...actions.querySelectorAll('button')];
      expect(buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['New chat', 'Close']);
      const close = buttons[1] as HTMLButtonElement;
      expect(close.className).toBe('qt-floating-dialog-close');
      expect(close.getAttribute('title')).toBe('Close');
      expect(close.querySelector('[data-icon="close"]')).not.toBeNull();
      expect(dialog.querySelector('.qt-floating-dialog-body')?.textContent).toContain('Inside');

      close.click();
      expect(fixture.componentInstance.closes()).toBe(1);
    });

    it('draws nothing while closed', async () => {
      const { fixture } = mount(Solo);
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      expect(document.querySelector('.qt-floating-dialog')).toBeNull();
      pressKey('Escape', document.body);
      expect(fixture.componentInstance.closes()).toBe(0);
    });

    it('starts where the caller says, kept inside the viewport', async () => {
      const { fixture } = mount(Solo);
      await settle(fixture);
      const { style } = floating();
      expect([style.left, style.top, style.width, style.height]).toEqual(['100px', '80px', '400px', '320px']);
      expect([style.minWidth, style.minHeight]).toEqual(['320px', '300px']);
    });

    it('centres itself when nothing says where', async () => {
      const { fixture } = mount(Stored);
      await settle(fixture);
      const { style } = floating();
      // (1200 − 420) / 2 and (900 − 520) / 2
      expect([style.left, style.top, style.width, style.height]).toEqual(['390px', '190px', '420px', '520px']);
    });

    it('starts from what was stored', async () => {
      window.localStorage.setItem('test:stored-geo', JSON.stringify({ x: 30, y: 40, width: 5000, height: 100 }));
      const { fixture } = mount(Stored);
      await settle(fixture);
      const { style } = floating();
      // Width held to the viewport less 20px, height raised to the minimum.
      expect([style.left, style.top, style.width, style.height]).toEqual(['30px', '40px', '1180px', '300px']);
    });

    it('drags by its title bar, stores where it lands and tells the caller', async () => {
      const { fixture } = mount(Solo);
      const host = fixture.componentInstance;
      await settle(fixture);
      const header = floating().querySelector('.qt-floating-dialog-header') as HTMLElement;

      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 150, clientY: 90 });
      header.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 350, clientY: 190 }));
      await settle(fixture);
      expect([floating().style.left, floating().style.top]).toEqual(['300px', '180px']);
      const moved = { x: 300, y: 180, width: 400, height: 320 };
      expect(host.geometries()).toEqual([moved]);
      expect(JSON.parse(window.localStorage.getItem('test:help-geo') ?? 'null')).toEqual(moved);

      // Never dragged out of reach: 40px of it stays in the viewport.
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 5000, clientY: 5000 }));
      await settle(fixture);
      expect([floating().style.left, floating().style.top]).toEqual(['1160px', '860px']);

      document.dispatchEvent(new MouseEvent('mouseup'));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10 }));
      expect(host.geometries()).toHaveLength(2);
    });

    it('does not drag from a button in the title bar', async () => {
      const { fixture } = mount(Solo);
      await settle(fixture);
      const close = floating().querySelector('.qt-floating-dialog-close') as HTMLElement;
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 150, clientY: 90 });
      close.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(false);
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: 350, clientY: 190 }));
      expect(fixture.componentInstance.geometries()).toEqual([]);
    });

    it('records a new size when the reader resizes it', async () => {
      const { fixture } = mount(Solo);
      await settle(fixture);
      const watcher = observed.find((entry) => entry.target === floating());
      expect(watcher).toBeDefined();
      const resize = (width: number, height: number) =>
        watcher?.callback([{ contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver);

      // Within two pixels: nothing to record.
      resize(401, 321);
      expect(fixture.componentInstance.geometries()).toEqual([]);

      resize(500, 360);
      await settle(fixture);
      expect(fixture.componentInstance.geometries()).toEqual([{ x: 100, y: 80, width: 500, height: 360 }]);
      expect(floating().style.width).toBe('500px');
    });

    it('Escape anywhere closes it while no modal is open, and never a prevented one', async () => {
      const { fixture } = mount(Solo);
      await settle(fixture);
      pressKey('Escape', document.body);
      expect(fixture.componentInstance.closes()).toBe(1);

      const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      prevented.preventDefault();
      document.body.dispatchEvent(prevented);
      expect(fixture.componentInstance.closes()).toBe(1);
    });

    it('takes focus on open, leaves Tab alone, and hands focus back on close', async () => {
      const { fixture, element } = mount(Solo);
      const host = fixture.componentInstance;
      host.open.set(false);
      await settle(fixture);
      const opener = element.querySelector('[data-testid="opener"]') as HTMLButtonElement;
      opener.focus();
      opener.click();
      await settle(fixture);
      await nextFrame();
      expect(document.activeElement).toBe(floating());

      const buttons = [...floating().querySelectorAll('button')];
      buttons[buttons.length - 1]?.focus();
      expect(pressKey('Tab').defaultPrevented).toBe(false);
      buttons[0]?.focus();
      expect(pressKey('Tab', buttons[0], { shiftKey: true }).defaultPrevented).toBe(false);

      host.open.set(false);
      await settle(fixture);
      expect(document.activeElement).toBe(opener);
    });

    it('opens the dialogs of what is inside it on the window (#645)', async () => {
      const { fixture } = mount(Solo);
      await settle(fixture);
      expect(scopeSeen).toBe(true);
    });

    it('takes the dialog with it when it is destroyed while open', async () => {
      const { fixture } = mount(Solo);
      await settle(fixture);
      fixture.componentInstance.mounted.set(false);
      await settle(fixture);
      expect(document.querySelector('.qt-floating-dialog')).toBeNull();
    });
  });
});
