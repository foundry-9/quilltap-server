import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import {
  NAV_GROUPS,
  NAV_PINNED,
  NAV_PROFILE,
  NAV_TOP,
  navItemTabKinds,
  type NavItem,
  type NavItemId,
} from '@/lib/navigation/registry';
import type { TabKind } from '@/lib/workspace/types';

import { DialogFocus } from '../ui/dialog-focus';
import { Icon } from '../ui/icon';
import { QuickHideDoor } from './doors';
import { NARROW_DRAWER_ID, NarrowDrawer } from './narrow-drawer';
import { NavFlyout, navFlyoutId } from './nav-flyout';
import { NavRailService } from './nav-rail.service';
import { WorkspaceSession } from './session';

/** A plain link's click: the browser keeps modifier- and middle-clicks (new tab). */
export function isPlainClick(event: MouseEvent): boolean {
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0);
}

/**
 * The top of the rail, drawn from the navigation registry: the plain buttons
 * (Home, Characters) and the four group buttons, each opening its flyout.
 * Each button carries a `qt-collapsed-nav-label` with its registry label,
 * shown only when the rail is the narrow layout's drawer. The port of
 * `CollapsedNav` (`components/layout/left-sidebar/collapsed-nav.tsx`).
 */
@Component({
  selector: 'qt-collapsed-nav',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <nav class="qt-collapsed-nav" aria-label="Quick navigation">
      @for (item of top; track item.id) {
        <a
          [attr.href]="item.target.href"
          (click)="onPlainClick(item, $event)"
          class="qt-collapsed-nav-button"
          [attr.data-nav]="item.id"
          [attr.aria-current]="currentFor(kindsOf(item))"
          [attr.title]="item.label"
          [attr.aria-label]="item.label"
        >
          <qt-icon [name]="item.icon" [class]="item.id === 'home' ? 'w-8 h-8' : 'w-7 h-7'" />
          <span class="qt-collapsed-nav-label">{{ item.label }}</span>
        </a>
      }
      @for (group of groups; track group.id) {
        @let isOpen = rail.openMenu()?.id === group.id;
        <button
          type="button"
          (click)="rail.toggleFlyout(group.id, group.id)"
          (keydown)="onGroupKeydown(group.id, $event)"
          class="qt-collapsed-nav-button"
          [attr.data-nav]="group.id"
          aria-haspopup="menu"
          [attr.aria-expanded]="isOpen"
          [attr.aria-controls]="isOpen ? flyoutId(group.id) : null"
          [attr.aria-current]="currentFor(group.kinds)"
          [attr.title]="group.label"
          [attr.aria-label]="group.label"
        >
          <qt-icon [name]="group.icon" class="w-7 h-7" />
          <span class="qt-collapsed-nav-label">{{ group.label }}</span>
        </button>
      }
    </nav>
  `,
})
export class CollapsedNav {
  protected readonly rail = inject(NavRailService);
  protected readonly top = NAV_TOP;
  protected readonly groups = NAV_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    icon: group.icon,
    kinds: group.items.flatMap((item) => navItemTabKinds(item)),
  }));
  protected readonly flyoutId = navFlyoutId;

  protected kindsOf(item: NavItem): readonly TabKind[] {
    return navItemTabKinds(item);
  }

  /**
   * The button for the surface on show carries `aria-current="page"`: the
   * rail's only active indication, for assistive tech and themes alike. A
   * group is current when one of its rows is.
   */
  protected currentFor(kinds: readonly TabKind[]): 'page' | null {
    const current = this.rail.currentTabKind();
    return current && kinds.includes(current) ? 'page' : null;
  }

  protected onPlainClick(item: NavItem<NavItemId>, event: MouseEvent): void {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    this.rail.activate(item.id);
  }

  protected onGroupKeydown(groupId: (typeof NAV_GROUPS)[number]['id'], event: KeyboardEvent): void {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      this.rail.openFlyout(groupId, groupId, { focusFirst: true });
    }
  }
}

/**
 * The profile button at the foot of the rail. Its menu (Profile, About) is
 * the registry's `NAV_PROFILE`, drawn by the rail's flyout like any group.
 * The port of `ProfileMenu` (`components/layout/left-sidebar/profile-menu.tsx`).
 */
@Component({
  selector: 'qt-profile-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (session.user()) {
      <button
        type="button"
        (click)="rail.toggleFlyout(profile.id, profile.id)"
        (keydown)="onKeydown($event)"
        class="qt-left-sidebar-profile w-full"
        [attr.data-nav]="profile.id"
        [attr.title]="profile.label"
        [attr.aria-label]="profile.label + ' menu'"
        [attr.aria-expanded]="isOpen()"
        aria-haspopup="menu"
        [attr.aria-controls]="isOpen() ? flyoutId : null"
      >
        @if (image(); as image) {
          <img [src]="image" alt="" class="qt-left-sidebar-profile-avatar object-cover" (error)="failedImage.set(image)" />
        } @else {
          <div class="qt-left-sidebar-profile-avatar flex items-center justify-center">
            <qt-icon name="profile" class="w-4 h-4 qt-text-secondary" />
          </div>
        }
        <span class="qt-collapsed-nav-label">{{ profile.label }}</span>
      </button>
    }
  `,
})
export class ProfileMenu {
  protected readonly session = inject(WorkspaceSession);
  protected readonly rail = inject(NavRailService);
  protected readonly profile = NAV_PROFILE;
  protected readonly flyoutId = navFlyoutId(NAV_PROFILE.id);

  /**
   * The picture address that last failed to load. Kept by address so choosing
   * a new picture tries again instead of staying on the placeholder.
   */
  protected readonly failedImage = signal<string | null>(null);
  protected readonly image = computed(() => {
    const image = this.session.user()?.image;
    return image && image !== this.failedImage() ? image : null;
  });
  protected readonly isOpen = computed(() => this.rail.openMenu()?.id === NAV_PROFILE.id);

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.rail.openFlyout(NAV_PROFILE.id, NAV_PROFILE.id, { focusFirst: true });
    }
  }
}

/**
 * The bottom of the rail, drawn from the registry's pinned items (Help,
 * Quick-hide, Settings) plus the profile button. Each stays one click away:
 * Help and Settings are what a lost operator looks for, and Quick-hide is a
 * privacy control a menu would defeat. The port of `SidebarFooter`
 * (`components/layout/left-sidebar/sidebar-footer.tsx`); the document picker
 * it mounted is asked for through the rail service's door.
 */
@Component({
  selector: 'qt-sidebar-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ProfileMenu],
  host: { class: 'contents' },
  template: `
    <div class="qt-left-sidebar-footer">
      <div class="qt-left-sidebar-footer-actions">
        @for (item of pinned; track item.id) {
          @if (item.id === 'quick-hide') {
            @let isOpen = rail.openMenu()?.id === 'quick-hide';
            <button
              type="button"
              (click)="rail.toggleFlyout('quick-hide', 'quick-hide', { focusFirst: true })"
              [attr.data-nav]="item.id"
              aria-haspopup="dialog"
              [attr.aria-expanded]="isOpen"
              [attr.aria-controls]="isOpen ? quickHideFlyoutId : null"
              class="qt-left-sidebar-item"
              [attr.title]="hasAnyHidden() ? item.label + ' (some things are hidden)' : item.label"
              [attr.aria-label]="item.label"
            >
              <qt-icon [name]="hasAnyHidden() ? 'eye-off' : 'eye'" class="qt-left-sidebar-item-icon w-7 h-7" />
              <span class="qt-collapsed-nav-label">{{ item.label }}</span>
            </button>
          } @else if (item.target.type === 'destination') {
            <a
              [attr.href]="item.target.href"
              (click)="onPlainClick(item, $event)"
              [attr.data-nav]="item.id"
              [attr.aria-current]="currentFor(item)"
              class="qt-left-sidebar-item"
              [attr.title]="item.label"
              [attr.aria-label]="item.label"
            >
              <qt-icon [name]="item.icon" class="qt-left-sidebar-item-icon w-7 h-7" />
              <span class="qt-collapsed-nav-label">{{ item.label }}</span>
            </a>
          } @else {
            @let availability = rail.availability(item.id);
            <button
              type="button"
              (click)="rail.activate(item.id)"
              [attr.data-nav]="item.id"
              [disabled]="availability.disabled"
              class="qt-left-sidebar-item"
              [attr.title]="availability.reason ? item.label + ' (' + availability.reason.toLowerCase() + ')' : item.label"
              [attr.aria-label]="item.label"
            >
              <qt-icon [name]="item.icon" class="qt-left-sidebar-item-icon w-7 h-7" />
              <span class="qt-collapsed-nav-label">{{ item.label }}</span>
            </button>
          }
        }
      </div>

      <qt-profile-menu />
    </div>
  `,
})
export class SidebarFooter {
  protected readonly rail = inject(NavRailService);
  private readonly quickHide = inject(QuickHideDoor, { optional: true });
  protected readonly pinned: readonly NavItem<NavItemId>[] = NAV_PINNED;
  protected readonly quickHideFlyoutId = navFlyoutId('quick-hide');
  protected readonly hasAnyHidden = computed(() => this.quickHide?.hasAnyHidden() ?? false);

  protected currentFor(item: NavItem): 'page' | null {
    const current = this.rail.currentTabKind();
    return current && navItemTabKinds(item).includes(current) ? 'page' : null;
  }

  protected onPlainClick(item: NavItem<NavItemId>, event: MouseEvent): void {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    this.rail.activate(item.id);
  }
}

/**
 * The rail, drawn from the navigation registry (`lib/navigation/registry.ts`):
 * Home and Characters, the four group menus, then the pinned Help,
 * Quick-hide, Settings and profile buttons. The port of `LeftSidebar`
 * (`components/layout/left-sidebar/index.tsx`).
 *
 * On a narrow viewport the rail is a drawer (`narrow-drawer.ts`): off-canvas
 * (`data-drawer="closed"`, and `inert` so nothing in it takes focus) until the
 * page toolbar's Menu button opens it, with a scrim behind it. Open, it holds
 * focus (in on open, Tab kept inside, back to the Menu button on close);
 * Escape, the scrim and a choice close it, and each button shows its label
 * beside its icon. A group's flyout is a bottom sheet stacked above it.
 */
@Component({
  selector: 'qt-left-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsedNav, SidebarFooter, NavFlyout, DialogFocus],
  host: { class: 'contents' },
  template: `
    @if (drawer.open()) {
      <div class="qt-narrow-drawer-scrim" (click)="drawer.close()" aria-hidden="true"></div>
    }
    <aside
      [id]="drawerId"
      class="qt-left-sidebar qt-left-sidebar-collapsed"
      aria-label="Main navigation"
      [attr.data-drawer]="drawer.open() ? 'open' : 'closed'"
      [attr.inert]="drawer.narrow() && !drawer.open() ? '' : null"
      [attr.tabindex]="drawer.narrow() ? -1 : null"
      [qtDialogFocus]="drawer.open()"
      (keydown)="onKeydown($event)"
    >
      <div class="qt-left-sidebar-content">
        <qt-collapsed-nav />
      </div>

      <qt-sidebar-footer />
    </aside>
    <qt-nav-flyout />
  `,
})
export class LeftSidebar {
  protected readonly drawer = inject(NarrowDrawer);
  protected readonly drawerId = NARROW_DRAWER_ID;

  protected onKeydown(event: KeyboardEvent): void {
    if (!this.drawer.open()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.drawer.close();
    }
  }
}
