import { ChangeDetectionStrategy, Component, Injectable, computed, effect, inject, signal } from '@angular/core';

import { injectNarrowLayout } from '../ui/narrow-layout';

/** The rail's element id, for the Menu button's `aria-controls`. */
export const NARROW_DRAWER_ID = 'main-navigation-drawer';

/**
 * The rail as a drawer, on a narrow viewport: the port of
 * `NarrowDrawerProvider` (`components/layout/narrow-drawer.tsx`).
 *
 * Below `NARROW_MAX_WIDTH` the left rail is off-canvas. The Menu button at
 * the start of the page toolbar's left group (drawn only by CSS at narrow
 * width) opens it; the scrim, Escape, a choice in the rail and a widening
 * window close it. The toolbar's button and the rail read this one state.
 *
 * Provided by the workspace shell.
 */
@Injectable()
export class NarrowDrawer {
  /** The viewport is narrow, so the rail is a drawer. */
  readonly narrow = injectNarrowLayout();
  private readonly wanted = signal(false);
  /** The drawer is open (meaningful only while narrow). */
  readonly open = computed(() => this.narrow() && this.wanted());

  constructor() {
    // Widening the window puts the rail back in place: the drawer closes so a
    // later narrowing starts closed.
    effect(() => {
      if (!this.narrow()) this.wanted.set(false);
    });
  }

  toggle(): void {
    this.wanted.update((open) => !open);
  }

  close(): void {
    this.wanted.set(false);
  }
}

/**
 * The page toolbar's Menu button. Always drawn; `_narrow.css` hides it at
 * wide widths.
 */
@Component({
  selector: 'qt-narrow-menu-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="qt-narrow-menu-button"
      (click)="drawer.toggle()"
      [attr.aria-expanded]="drawer.open()"
      [attr.aria-controls]="drawerId"
    >
      Menu
    </button>
  `,
})
export class NarrowMenuButton {
  protected readonly drawer = inject(NarrowDrawer);
  protected readonly drawerId = NARROW_DRAWER_ID;
}
