import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';

import { clearBody, mount } from '../testing/dom';
import { ToastClearance, ToastsClear } from './toast-clearance';
import { ToastRegion } from './toast-region';
import { DEFAULT_TOAST_DURATIONS, MAX_VISIBLE_TOASTS, ToastService, toastIdFor } from './toast.service';

/** The app shell, as far as toasts go: the one region, mounted from the start. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ToastRegion],
  template: `
    <main><button type="button" data-testid="elsewhere">Elsewhere</button></main>
    <qt-toast-region />
  `,
})
class Shell {}

describe('ToastRegion', () => {
  let fixture: ComponentFixture<Shell>;
  let toasts: ToastService;

  beforeEach(() => {
    vi.useFakeTimers();
    fixture = mount(Shell).fixture;
    toasts = TestBed.inject(ToastService);
  });

  afterEach(() => {
    clearBody();
    vi.useRealTimers();
  });

  /** Show a toast and let the region draw it. */
  function show(fn: () => string): string {
    const id = fn();
    fixture.detectChanges();
    return id;
  }

  function advance(ms: number): void {
    vi.advanceTimersByTime(ms);
    fixture.detectChanges();
  }

  function region(): HTMLElement {
    const el = document.querySelector<HTMLElement>('[data-toast-container]');
    if (!el) throw new Error('no toast region');
    return el;
  }

  function toastEls(): HTMLElement[] {
    return Array.from(region().querySelectorAll<HTMLElement>('[data-toast-id]'));
  }

  function texts(): string[] {
    return toastEls().map((el) => el.firstElementChild?.textContent ?? '');
  }

  function toastEl(id: string): HTMLElement {
    const el = region().querySelector<HTMLElement>(`[data-toast-id="${id}"]`);
    if (!el) throw new Error(`toast ${id} is not showing`);
    return el;
  }

  function click(el: HTMLElement): void {
    el.click();
    fixture.detectChanges();
  }

  function hover(el: Element): void {
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    fixture.detectChanges();
  }

  describe('the live region (WCAG 4.1.3)', () => {
    // The old React UI made its region with the first toast, so that toast
    // waited 100 ms for the empty region to register. Here the region is in the
    // document from app start, so the first toast needs no wait.
    it('is in the document, empty, before the first toast, and draws every toast at once', () => {
      expect(region().getAttribute('aria-live')).toBe('polite');
      expect(region().textContent?.trim()).toBe('');

      show(() => toasts.success('Saved', 60_000));
      expect(region().textContent).toContain('Saved');

      show(() => toasts.info('Second notice', 60_000));
      expect(region().textContent).toContain('Second notice');
    });

    it('is a polite status region in the topmost floating layer', () => {
      expect(region().getAttribute('role')).toBe('status');
      expect(region().hasAttribute('data-qt-floating-layer')).toBe(true);
      expect(region().style.position).toBe('fixed');
      expect(region().style.bottom).toBe('20px');
      expect(region().style.right).toBe('20px');
      expect(region().style.pointerEvents).toBe('none');
      expect(region().style.display).toBe('flex');
      expect(region().style.flexDirection).toBe('column');
      expect(region().style.gap).toBe('10px');
      expect(region().style.maxWidth).toBe('400px');
    });
  });

  describe('stacking order', () => {
    // The dialog layers' highest z-index (z-[101]) and the start-up gates'
    // (9999) are named here, since a spec cannot read the source tree.
    it('puts the region above every dialog layer and below the start-up gates', () => {
      show(() => toasts.error('Saving failed', 60_000));
      const toastZ = Number(region().style.zIndex);
      expect(toastZ).toBeGreaterThan(101);
      expect(toastZ).toBeLessThan(9999);
    });
  });

  describe('what it stands clear of', () => {
    @Component({
      changeDetection: ChangeDetectionStrategy.OnPush,
      imports: [ToastRegion, ToastsClear],
      template: `@if (present()) { <div data-testid="composer" qtToastsClear></div> } <qt-toast-region />`,
    })
    class Chat {
      readonly present = signal(true);
    }
    const bottom = () => region().style.bottom;

    it('rises above marked controls beneath it, and comes down when they go', () => {
      clearBody();
      TestBed.resetTestingModule();
      const chat = mount(Chat).fixture;
      const service = TestBed.inject(ToastService);
      const { innerWidth, innerHeight } = window;
      let place = { top: innerHeight - 180, left: 0, right: innerWidth, width: innerWidth, height: 180 };
      vi.spyOn(document.querySelector('[data-testid="composer"]')!, 'getBoundingClientRect').mockImplementation(() => place as DOMRect);

      service.info('one', { duration: 'sticky' });
      chat.detectChanges();
      expect(bottom()).toBe('200px');

      // It grows, or the window changes.
      place = { ...place, top: innerHeight - 260, height: 260 };
      window.dispatchEvent(new Event('resize'));
      chat.detectChanges();
      expect(bottom()).toBe('280px');

      // In the left pane, the stack has nothing of it beneath.
      place = { ...place, right: innerWidth - 420, width: innerWidth - 420 };
      service.info('two', { duration: 'sticky' });
      chat.detectChanges();
      expect(bottom()).toBe('20px');

      // Behind another tab it has no size.
      place = { top: 0, left: 0, right: 0, width: 0, height: 0 };
      TestBed.inject(ToastClearance).measure();
      chat.detectChanges();
      expect(bottom()).toBe('20px');

      place = { top: innerHeight - 180, left: 0, right: innerWidth, width: innerWidth, height: 180 };
      TestBed.inject(ToastClearance).measure();
      chat.detectChanges();
      expect(bottom()).toBe('200px');
      chat.componentInstance.present.set(false);
      chat.detectChanges();
      chat.detectChanges();
      expect(bottom()).toBe('20px');
    });
  });

  describe('a toast', () => {
    it('is drawn as React draws it', () => {
      const id = show(() => toasts.success('Saved'));
      const el = toastEl(id);
      expect(el.classList.contains('app-toast')).toBe(true);
      for (const name of ['border', 'px-4', 'py-3', 'rounded-lg', 'shadow-lg', 'pointer-events-auto']) {
        expect(el.classList.contains(name)).toBe(true);
      }
      expect(el.style.display).toBe('flex');
      expect(el.style.alignItems).toBe('flex-start');
      expect(el.style.gap).toBe('0.75rem');
      expect(el.style.animation).toContain('slideInUp');
      const message = el.firstElementChild as HTMLElement;
      expect(message.tagName).toBe('SPAN');
      expect(message.style.minWidth).toBe('0px');
      expect(message.style.flex).toContain('1 1');
      const icon = el.querySelector('button.qt-toast-close .qt-icon');
      expect(icon?.getAttribute('data-icon')).toBe('close');
      expect(icon?.classList.contains('w-4')).toBe(true);
      expect(icon?.classList.contains('h-4')).toBe(true);
      expect(icon?.getAttribute('aria-hidden')).toBe('true');
    });

    it('takes the theme status colours of its type', () => {
      const has = (id: string, names: string) => names.split(' ').every((name) => toastEl(id).classList.contains(name));
      const ok = show(() => toasts.success('one'));
      expect(has(ok, 'qt-bg-success qt-text-success-foreground qt-border-success')).toBe(true);
      const bad = show(() => toasts.error('two'));
      const warn = show(() => toasts.warning('three'));
      const info = show(() => toasts.info('four'));
      expect(has(bad, 'qt-bg-destructive qt-text-destructive-foreground qt-border-destructive')).toBe(true);
      expect(has(warn, 'qt-bg-warning qt-text-warning-foreground qt-border-warning')).toBe(true);
      expect(has(info, 'qt-bg-info qt-text-info-foreground qt-border-info')).toBe(true);
      expect(has(info, 'qt-bg-success')).toBe(false);
    });
  });

  describe('toast options', () => {
    it('gives each type its own lifetime', () => {
      expect(DEFAULT_TOAST_DURATIONS).toEqual({ success: 4000, info: 5000, warning: 8000, error: 'sticky' });

      show(() => toasts.success('Saved'));
      show(() => toasts.info('For your information'));
      show(() => toasts.warning('Mind the gap'));
      expect(texts()).toEqual(['Saved', 'For your information', 'Mind the gap']);

      advance(3999);
      expect(texts()).toContain('Saved');
      advance(1);
      expect(texts()).not.toContain('Saved');

      advance(1000);
      expect(texts()).not.toContain('For your information');

      advance(3000);
      expect(texts()).toEqual([]);

      // An error stays until it is dismissed.
      show(() => toasts.error('It broke'));
      advance(10 * 60 * 1000);
      expect(texts()).toEqual(['It broke']);
    });

    it('lets an explicit duration win, as a number or in options', () => {
      show(() => toasts.error('Brief error', 2000));
      show(() => toasts.success('Lingering success', { duration: 'sticky' }));
      show(() => toasts.info('Long notice', { duration: 12000 }));

      advance(2000);
      expect(texts()).toEqual(['Lingering success', 'Long notice']);
      advance(10000);
      expect(texts()).toEqual(['Lingering success']);
    });

    it('dismisses on the close button', () => {
      const id = show(() => toasts.error('Close me'));

      const close = toastEl(id).querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
      expect(close).not.toBeNull();
      expect(close!.className).toContain('qt-toast-close');
      expect(close!.type).toBe('button');
      click(close!);

      expect(texts()).not.toContain('Close me');
    });

    it('holds the timer while the pointer is over the region, and resumes with the time left', () => {
      const id = show(() => toasts.success('Hover me'));
      advance(3000);

      hover(toastEl(id));
      advance(10000);
      expect(texts()).toContain('Hover me');

      hover(document.body);
      advance(999);
      expect(texts()).toContain('Hover me');
      advance(1);
      expect(texts()).not.toContain('Hover me');
    });

    it('holds the timer while focus is inside the region', () => {
      const id = show(() => toasts.info('Focus me'));
      const close = toastEl(id).querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!;

      // jsdom sends `focusin` itself when the button takes focus.
      close.focus();
      advance(20000);
      expect(texts()).toContain('Focus me');

      close.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
      advance(5000);
      expect(texts()).not.toContain('Focus me');
    });

    it('keeps holding while focus moves from one toast button to another, and lets go when it leaves', () => {
      const id = show(() => toasts.info('Two buttons', { action: { label: 'Retry', onClick: () => {} } }));
      const [action, close] = Array.from(toastEl(id).querySelectorAll<HTMLButtonElement>('button'));

      action.focus();
      action.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: close }));
      close.focus();
      advance(20000);
      expect(texts()).toContain('Two buttons');

      const elsewhere = document.querySelector<HTMLButtonElement>('[data-testid="elsewhere"]')!;
      close.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: elsewhere }));
      elsewhere.focus();
      advance(5000);
      expect(texts()).not.toContain('Two buttons');
    });

    it('merges a repeat into the toast already showing and restarts its timer', () => {
      const first = show(() => toasts.success('Copied'));
      advance(3000);
      const second = show(() => toasts.success('Copied'));

      expect(second).toBe(first);
      expect(texts().filter((t) => t === 'Copied')).toHaveLength(1);

      advance(3999);
      expect(texts()).toContain('Copied');
      advance(1);
      expect(texts()).not.toContain('Copied');
    });

    it('does not merge the same text across types', () => {
      show(() => toasts.success('Done'));
      show(() => toasts.error('Done'));
      expect(texts().filter((t) => t === 'Done')).toHaveLength(2);
    });

    it('shows at most three, dropping the oldest timed toast first', () => {
      expect(MAX_VISIBLE_TOASTS).toBe(3);
      show(() => toasts.error('error one'));
      show(() => toasts.success('success one'));
      show(() => toasts.error('error two'));
      show(() => toasts.success('success two'));
      expect(texts()).toEqual(['error one', 'error two', 'success two']);

      show(() => toasts.error('error three'));
      expect(texts()).toEqual(['error one', 'error two', 'error three']);
    });

    it('drops the oldest when every toast showing is sticky', () => {
      for (const n of [1, 2, 3, 4]) show(() => toasts.error(`sticky ${n}`));

      expect(texts()).toEqual(['sticky 2', 'sticky 3', 'sticky 4']);
    });

    it('runs an action, then dismisses the toast', () => {
      const onClick = vi.fn();
      const id = show(() => toasts.show('The queue would not have them.', {
        type: 'error',
        action: { label: 'Retry', onClick },
      }));

      const action = Array.from(toastEl(id).querySelectorAll('button')).find((b) => b.textContent === 'Retry');
      expect(action).toBeDefined();
      expect(action!.className).toContain('qt-toast-action');
      expect(action!.type).toBe('button');
      click(action!);

      expect(onClick).toHaveBeenCalledTimes(1);
      expect(texts()).not.toContain('The queue would not have them.');
    });

    it('draws no action button on a toast without one', () => {
      const id = show(() => toasts.info('Plain'));
      expect(toastEl(id).querySelector('.qt-toast-action')).toBeNull();
      expect(toastEl(id).querySelectorAll('button')).toHaveLength(1);
    });

    it('gives an action\'s toast a stable id: a repeat replaces it, a success dismisses it (#651)', () => {
      const id = toastIdFor('wardrobe-preview-avatar', 'c1', null);
      expect(id).toBe('action:wardrobe-preview-avatar:c1:-');

      show(() => toasts.error('No appearance data', { id }));
      show(() => toasts.error('Another action failed'));
      const again = show(() => toasts.error('The provider refused', { id }));

      expect(again).toBe(id);
      expect(toastEl(id).textContent).toContain('The provider refused');
      // Replaced, not stacked; the newest takes the newest place.
      expect(texts()).toEqual(['Another action failed', 'The provider refused']);

      toasts.dismiss(id);
      fixture.detectChanges();
      expect(texts()).toEqual(['Another action failed']);
      // Dismissing an id with nothing showing is a no-op.
      toasts.dismiss(id);
      fixture.detectChanges();
      expect(texts()).toEqual(['Another action failed']);
    });

    it('replaces across types under one id, and folds a plain twin of its text into it', () => {
      const id = toastIdFor('upload', 'f1');
      show(() => toasts.warning('Upload is slow', { id }));
      show(() => toasts.error('Upload failed'));
      show(() => toasts.error('Upload failed', { id }));

      expect(texts()).toEqual(['Upload failed']);
      expect(toastEl(id).getAttribute('role')).toBe('alert');
    });

    it('keeps the roles: a polite region, errors as alerts', () => {
      const err = show(() => toasts.error('Alarm'));
      const ok = show(() => toasts.success('Calm'));

      expect(region().getAttribute('aria-live')).toBe('polite');
      expect(toastEl(err).getAttribute('role')).toBe('alert');
      expect(toastEl(ok).getAttribute('role')).toBeNull();
    });

    it('lets go of its hold when the toast under the pointer is dismissed', () => {
      const id = show(() => toasts.error('Under the pointer'));
      hover(toastEl(id));
      click(toastEl(id).querySelector<HTMLButtonElement>('.qt-toast-close')!);

      // No leave event followed, yet the next toast's timer runs.
      show(() => toasts.success('Next'));
      advance(4000);
      expect(texts()).toEqual([]);
    });
  });
});
