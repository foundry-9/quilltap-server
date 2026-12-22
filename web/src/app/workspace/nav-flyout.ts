import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  afterRenderEffect,
  computed,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  type Type,
} from '@angular/core';

import { NAV_GROUPS, NAV_PROFILE, type NavItem, type NavItemId } from '@/lib/navigation/registry';

import { windowContainer } from '../ui/dialog-layer';
import { Icon } from '../ui/icon';
import { injectNarrowLayout } from '../ui/narrow-layout';
import { NavPanelViews, notPortedSentence, type NavPanelId } from './doors';
import { NavRailService, railButtonFor, type NavMenuId, type OpenNavMenu } from './nav-rail.service';

/** Gap between the rail button and the flyout, and the viewport margin. */
const GAP = 6;
const MARGIN = 8;

const PANEL_TITLES: Record<NavPanelId, string> = { themes: 'Theme', 'quick-hide': 'Quick-hide' };

/** The id of a flyout's menu (or panel), for its button's `aria-controls`. */
export function navFlyoutId(id: NavMenuId): string {
  return `qt-nav-flyout-${id}`;
}

function menuFor(id: NavMenuId): { label: string; items: readonly NavItem<NavItemId>[] } | null {
  if (id === NAV_PROFILE.id) return NAV_PROFILE;
  return NAV_GROUPS.find((group) => group.id === id) ?? null;
}

interface Placement {
  left: number;
  top: number;
}

/**
 * Beside the rail button, top-aligned with it, clamped to the viewport. A
 * pinned button's flyout (near the bottom of the rail) opens upward.
 */
function placeBeside(anchor: HTMLElement, flyout: HTMLElement): Placement {
  const a = anchor.getBoundingClientRect();
  const height = flyout.offsetHeight;
  const left = a.right + GAP;
  const opensUpward = a.top > window.innerHeight / 2;
  let top = opensUpward ? a.bottom - height : a.top;
  top = Math.max(MARGIN, Math.min(top, window.innerHeight - height - MARGIN));
  return { left, top };
}

/**
 * One open flyout. Made afresh for each menu, so switching menus starts each
 * with its own position and focus.
 */
@Component({
  selector: 'qt-nav-flyout-body',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgComponentOutlet],
  host: { class: 'contents' },
  template: `
    @if (group(); as group) {
      <div
        #flyout
        tabindex="-1"
        [class]="className()"
        [style.position]="sheet() ? null : 'fixed'"
        [style.visibility]="sheet() || place() ? null : 'hidden'"
        [style.left.px]="sheet() ? null : place()?.left"
        [style.top.px]="sheet() ? null : place()?.top"
        [attr.data-nav-menu]="menu().id"
        (keydown)="onKeydown($event)"
      >
        <p [id]="headingId()" class="qt-left-sidebar-menu-heading">{{ group.label }}</p>
        <div role="menu" [id]="flyoutId()" [attr.aria-labelledby]="headingId()" class="qt-left-sidebar-menu">
          @for (item of group.items; track item.id) {
            @let availability = rail.availability(item.id);
            @if (item.target.type === 'destination' && !availability.disabled) {
              <a
                role="menuitem"
                [attr.href]="item.target.href"
                class="qt-left-sidebar-menu-item"
                [attr.data-nav]="item.id"
                tabindex="-1"
                (click)="choose(item, $event)"
              >
                <qt-icon [name]="item.icon" class="qt-left-sidebar-menu-item-icon w-5 h-5" />
                <span class="qt-left-sidebar-menu-item-text">
                  <span class="qt-left-sidebar-menu-item-label">{{ item.label }}</span>
                  @if (availability.reason; as reason) {
                    <span [id]="reasonId(item.id)" class="qt-left-sidebar-menu-item-reason">{{ reason }}</span>
                  }
                </span>
              </a>
            } @else {
              <button
                type="button"
                role="menuitem"
                class="qt-left-sidebar-menu-item"
                [attr.data-nav]="item.id"
                tabindex="-1"
                [attr.aria-disabled]="availability.disabled || null"
                [attr.aria-describedby]="availability.reason ? reasonId(item.id) : null"
                (click)="choose(item, $event)"
              >
                <qt-icon [name]="item.icon" class="qt-left-sidebar-menu-item-icon w-5 h-5" />
                <span class="qt-left-sidebar-menu-item-text">
                  <span class="qt-left-sidebar-menu-item-label">{{ item.label }}</span>
                  @if (availability.reason; as reason) {
                    <span [id]="reasonId(item.id)" class="qt-left-sidebar-menu-item-reason">{{ reason }}</span>
                  }
                </span>
              </button>
            }
          }
        </div>
      </div>
    } @else {
      <div
        #flyout
        [id]="flyoutId()"
        role="dialog"
        [attr.aria-labelledby]="headingId()"
        tabindex="-1"
        [class]="className()"
        [style.position]="sheet() ? null : 'fixed'"
        [style.visibility]="sheet() || place() ? null : 'hidden'"
        [style.left.px]="sheet() ? null : place()?.left"
        [style.top.px]="sheet() ? null : place()?.top"
        [attr.data-nav-menu]="menu().id"
        (keydown)="onKeydown($event)"
      >
        <p [id]="headingId()" class="qt-left-sidebar-menu-heading">{{ panelTitle() }}</p>
        @if (panelView(); as view) {
          <ng-container *ngComponentOutlet="view" />
        } @else if (!panelLoader) {
          <p class="qt-text-small qt-text-secondary" data-testid="nav-panel-not-ported">{{ panelNotPorted() }}</p>
        }
      </div>
    }
  `,
})
export class NavFlyoutBody {
  readonly menu = input.required<OpenNavMenu>();

  protected readonly rail = inject(NavRailService);
  /** A narrow viewport shows the flyout as a bottom sheet. */
  protected readonly sheet = injectNarrowLayout();
  private readonly flyout = viewChild<ElementRef<HTMLElement>>('flyout');
  private readonly panels = inject(NavPanelViews, { optional: true });

  protected readonly group = computed(() => menuFor(this.menu().id));
  protected readonly headingId = computed(() => `qt-nav-flyout-${this.menu().id}-heading`);
  protected readonly flyoutId = computed(() => navFlyoutId(this.menu().id));
  protected readonly className = computed(
    () => `qt-left-sidebar-popout${this.sheet() ? ' qt-left-sidebar-popout-sheet' : ''}`,
  );
  protected readonly panelTitle = computed(() => PANEL_TITLES[this.menu().id as NavPanelId] ?? '');
  protected readonly panelNotPorted = computed(() => notPortedSentence(`The ${this.panelTitle()} panel`));

  /** Where the flyout sits beside its button; null until it has been measured. */
  protected readonly place = signal<Placement | null>(null);
  protected readonly panelView = signal<Type<unknown> | null>(null);
  /** The panel's loader, when a lane has ported it. Read once: a flyout body lives for one menu. */
  protected panelLoader: (() => Promise<Type<unknown>>) | undefined;
  /** The flyout as last placed: it lives outside this component's element, so it is removed by hand. */
  private placed: HTMLElement | null = null;

  constructor() {
    const destroyRef = inject(DestroyRef);

    // `.qt-workspace` is `isolation: isolate`, so a flyout left inside the
    // rail would sit under the workspace toolbar: it goes to the window.
    // Place it once it has a size; again when the window changes.
    const position = () => {
      const el = this.flyout()?.nativeElement;
      if (!el) return;
      const anchor = railButtonFor(this.menu().anchor);
      this.place.set(this.sheet() || !anchor ? null : placeBeside(anchor, el));
    };
    afterRenderEffect(() => {
      const el = this.flyout()?.nativeElement ?? null;
      this.sheet();
      this.panelView();
      if (this.placed && this.placed !== el) this.placed.remove();
      this.placed = el;
      if (!el) return;
      const container = windowContainer();
      if (container && el.parentNode !== container) container.appendChild(el);
      position();
    });
    // Focus into the flyout on open, once it has moved and been placed (a
    // hidden element takes no focus, and moving one drops it): the first row
    // for a menu, the first control of a panel opened from the keyboard, the
    // flyout itself otherwise (so Escape and arrows work).
    let focusedOnce = false;
    let frame: number | null = null;
    afterRenderEffect(() => {
      const el = this.flyout()?.nativeElement;
      const shown = this.sheet() || this.place() !== null;
      if (!el || !shown || focusedOnce) return;
      focusedOnce = true;
      // One frame later, when the placement has been drawn.
      frame = requestAnimationFrame(() => {
        frame = null;
        const firstRow = el.querySelector<HTMLElement>('[role="menuitem"]');
        const firstControl = el.querySelector<HTMLElement>('button, a[href], input');
        if (firstRow) firstRow.focus();
        else if (untracked(this.menu).focusFirst && firstControl) firstControl.focus();
        else el.focus();
      });
    });
    destroyRef.onDestroy(() => {
      if (frame !== null) cancelAnimationFrame(frame);
    });
    window.addEventListener('resize', position);
    destroyRef.onDestroy(() => {
      window.removeEventListener('resize', position);
      this.placed?.remove();
    });

    // An outside press closes without stealing focus back to the rail; a
    // press on the anchor button is left to its own toggle.
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (this.flyout()?.nativeElement.contains(target)) return;
      if (railButtonFor(this.menu().anchor)?.contains(target)) return;
      this.rail.closeFlyout({ restoreFocus: false });
    };
    // Escape is heard at the document: a panel's content may redraw and drop
    // focus to <body>, where the flyout's own handler would never see the key.
    // Focus elsewhere (another dialog, the Brahma Console) keeps its Escape.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const active = document.activeElement;
      const ours =
        !active ||
        active === windowContainer() ||
        this.flyout()?.nativeElement.contains(active) ||
        railButtonFor(this.menu().anchor)?.contains(active);
      if (!ours) return;
      event.preventDefault();
      event.stopPropagation();
      this.rail.closeFlyout();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEscape, true);
    destroyRef.onDestroy(() => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEscape, true);
    });

    // A panel's contents belong to another lane: fetch them when asked for.
    afterNextRender(() => {
      if (this.group()) return;
      this.panelLoader = this.panels?.views[this.menu().id as NavPanelId];
      void this.panelLoader?.().then(
        (view) => this.panelView.set(view),
        (error: unknown) => console.error('[nav] Could not fetch the panel', { id: this.menu().id, error }),
      );
    });
  }

  protected reasonId(id: string): string {
    return `qt-nav-reason-${id}`;
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (!this.group()) return;
    if (event.key === 'Tab' || event.key === 'ArrowLeft') {
      event.preventDefault();
      this.rail.closeFlyout();
      return;
    }
    const rows = Array.from(
      this.flyout()?.nativeElement.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % rows.length;
    else if (event.key === 'ArrowUp') next = at < 0 ? rows.length - 1 : (at - 1 + rows.length) % rows.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
    if (next !== null) {
      event.preventDefault();
      rows[next]?.focus();
    }
  }

  protected choose(item: NavItem<NavItemId>, event: MouseEvent): void {
    // A modifier- or middle-click on a destination is the browser's (new tab).
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) return;
    event.preventDefault();
    if (this.rail.availability(item.id).disabled) return;
    this.rail.activate(item.id);
  }
}

/**
 * The rail's flyout: the open menu (a group or the profile menu) or panel
 * (themes, quick-hide), placed in the window. The port of `NavFlyout`
 * (`components/layout/left-sidebar/nav-flyout.tsx`).
 *
 * One flyout is open at a time (the rail service holds which). It opens on
 * click, never hover; Escape, an outside press or a choice closes it and
 * focus returns to its rail button. Menus are `role="menu"` with
 * Up/Down/Home/End; Left closes. At narrow width the flyout is a sheet along
 * the bottom of the screen, above the rail's drawer.
 *
 * A panel's contents are another lane's ({@link NavPanelViews}); until that
 * lane ports them the panel says so.
 */
@Component({
  selector: 'qt-nav-flyout',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NavFlyoutBody],
  host: { class: 'contents' },
  template: `
    @for (menu of menus(); track menu.id) {
      <qt-nav-flyout-body [menu]="menu" />
    }
  `,
})
export class NavFlyout {
  private readonly rail = inject(NavRailService);
  protected readonly menus = computed(() => {
    const menu = this.rail.openMenu();
    return menu ? [menu] : [];
  });
}
