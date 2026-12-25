import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, untracked, viewChild } from '@angular/core';

import type { ToastEntry, ToastType } from '@/lib/ui/toast-store';

import { Icon } from './icon';
import { ToastClearance } from './toast-clearance';
import { ToastService } from './toast.service';

// Theme status colours: every bundle pairs each fill with a foreground at
// 4.5:1 or better.
const TOAST_STYLES: Record<ToastType, string> = {
  success: 'qt-bg-success qt-text-success-foreground qt-border-success',
  error: 'qt-bg-destructive qt-text-destructive-foreground qt-border-destructive',
  warning: 'qt-bg-warning qt-text-warning-foreground qt-border-warning',
  info: 'qt-bg-info qt-text-info-foreground qt-border-info',
};

/**
 * The toast region: the bottom-right stack the toast service's list is drawn
 * in. Mounted once, by the app shell; nothing else draws a toast. It rises to
 * stand clear of what is marked `qtToastsClear` (the composer).
 *
 * It is a polite live region, so a screen reader announces each toast as it
 * lands; an error is an alert and interrupts. While the pointer is over the
 * region or focus is inside it, every timer waits. It is part of the topmost
 * floating layer: a press on a toast's buttons is not a press outside the
 * dialog beneath.
 *
 * It sits above every dialog overlay (z-[60] to z-[101]), so a toast raised
 * from inside a modal is visible, and below the full-screen start-up gates.
 */
@Component({
  selector: 'qt-toast-region',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  // No class on the host: the region inside is fixed to the window, so the
  // host holds nothing in the flow.
  host: {
    '(window:resize)': 'clearance.measure()',
    '(document:mouseover)': 'onMouseOver($event)',
    '(document:focusin)': 'onFocusIn($event)',
    '(document:focusout)': 'onFocusOut($event)',
  },
  template: `
    <div
      #region
      role="status"
      aria-live="polite"
      data-toast-container=""
      data-qt-floating-layer=""
      [style.bottom.px]="clearance.bottom()"
      style="position: fixed; right: 20px; z-index: 1000; pointer-events: none; display: flex; flex-direction: column; gap: 10px; max-width: 400px;"
    >
      <div style="display: flex; flex-direction: column; gap: 10px;">
        @for (toast of toasts(); track toast.id) {
          <div
            class="app-toast border px-4 py-3 rounded-lg shadow-lg pointer-events-auto"
            [class]="styles(toast)"
            [attr.role]="toast.type === 'error' ? 'alert' : null"
            [attr.data-toast-id]="toast.id"
            style="animation: slideInUp 0.3s ease-out; display: flex; align-items: flex-start; gap: 0.75rem;"
          >
            <span style="flex: 1 1 auto; min-width: 0;">{{ toast.message }}</span>
            @if (toast.action; as action) {
              <button type="button" class="qt-toast-action" (click)="act(toast)">{{ action.label }}</button>
            }
            <button type="button" class="qt-toast-close" aria-label="Dismiss" (click)="service.dismiss(toast.id)">
              <qt-icon name="close" class="w-4 h-4" />
            </button>
          </div>
        }
      </div>
    </div>
  `,
})
export class ToastRegion {
  protected readonly service = inject(ToastService);
  protected readonly clearance = inject(ToastClearance);
  protected readonly toasts = this.service.toasts;
  private readonly region = viewChild.required<ElementRef<HTMLElement>>('region');

  constructor() {
    // What the stack is kept off may have been moved with no change of size since the last toast.
    effect(() => {
      this.toasts();
      untracked(() => this.clearance.measure());
    });
  }

  protected styles(toast: ToastEntry): string {
    return TOAST_STYLES[toast.type];
  }

  /** The action runs, then its toast goes. */
  protected act(toast: ToastEntry): void {
    toast.action?.onClick();
    this.service.dismiss(toast.id);
  }

  // Hover and focus are read at the document, so leaving the region is seen
  // even when the toast under the pointer or holding focus has just gone.
  protected onMouseOver(event: Event): void {
    this.service.setHeld({ hovered: this.contains(event.target) });
  }

  protected onFocusIn(event: Event): void {
    this.service.setHeld({ focused: this.contains(event.target) });
  }

  protected onFocusOut(event: Event): void {
    const next = (event as FocusEvent).relatedTarget;
    if (!next || !this.contains(next)) this.service.setHeld({ focused: false });
  }

  private contains(target: EventTarget | null): boolean {
    return target instanceof Node && this.region().nativeElement.contains(target);
  }
}
