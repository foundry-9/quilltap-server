import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, effect, inject, signal } from '@angular/core';

import { Icon } from '../ui/icon';
import { booleanCodec, persistentState } from '../ui/persistent-state';

const STORAGE_KEY = 'quilltap.contentWidth.isWide';
const WIDE_VIEWPORT_MIN = 1000;
const NARROW_WIDTH = '900px';
const WIDE_WIDTH = '100%';
const NARROW_PAGE_WIDTH = '75rem';
const WIDE_PAGE_WIDTH = '100%';

/**
 * The content width preference (narrow or wide) for single-column layouts:
 * the port of `ContentWidthProvider`
 * (`components/providers/content-width-provider.tsx`). The preference is kept
 * in the browser under the key React uses, and applied as two CSS variables
 * and `data-full-width` on `<html>`.
 */
@Injectable({ providedIn: 'root' })
export class ContentWidth {
  /** Whether wide mode is chosen. */
  readonly isWide = persistentState(STORAGE_KEY, false, booleanCodec);
  private readonly canApply = signal(false);
  /** Whether the viewport is large enough for wide mode to apply (1000px and up). */
  readonly canApplyWide = this.canApply.asReadonly();

  constructor() {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mediaQuery = window.matchMedia(`(min-width: ${WIDE_VIEWPORT_MIN}px)`);
      const update = () => this.canApply.set(mediaQuery.matches);
      update();
      mediaQuery.addEventListener('change', update);
      inject(DestroyRef).onDestroy(() => mediaQuery.removeEventListener('change', update));
    }

    effect(() => {
      if (typeof document === 'undefined') return;
      const root = document.documentElement;
      const shouldApplyWide = this.isWide() && this.canApply();
      root.style.setProperty('--qt-chat-message-row-max-width', shouldApplyWide ? WIDE_WIDTH : NARROW_WIDTH);
      root.style.setProperty('--qt-page-max-width', shouldApplyWide ? WIDE_PAGE_WIDTH : NARROW_PAGE_WIDTH);
      // For CSS selectors that need to know about full-width mode.
      if (shouldApplyWide) root.setAttribute('data-full-width', 'true');
      else root.removeAttribute('data-full-width');
    });
  }

  toggleWidth(): void {
    this.isWide.update((wide) => !wide);
  }

  setWidth(wide: boolean): void {
    this.isWide.set(wide);
  }
}

/**
 * The page toolbar's button that switches between the narrow and the wide
 * content width: the port of `NavContentWidthToggle`
 * (`components/dashboard/nav-content-width-toggle.tsx`). Drawn only where the
 * viewport is wide enough for the wide mode to apply.
 */
@Component({
  selector: 'qt-content-width-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (width.canApplyWide()) {
      <button
        type="button"
        (click)="width.toggleWidth()"
        class="qt-navbar-toggle"
        [class.qt-navbar-toggle-active]="width.isWide()"
        [attr.title]="label()"
        [attr.aria-label]="label()"
        [attr.aria-pressed]="width.isWide()"
      >
        <qt-icon [name]="width.isWide() ? 'compress' : 'expand'" class="w-5 h-5" />
      </button>
    }
  `,
})
export class ContentWidthToggle {
  protected readonly width = inject(ContentWidth);
  protected label(): string {
    return this.width.isWide() ? 'Switch to narrow layout' : 'Switch to wide layout';
  }
}
