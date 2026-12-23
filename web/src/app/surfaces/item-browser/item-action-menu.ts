import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  TemplateRef,
  afterRenderEffect,
  computed,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { clickOutside } from '../../ui/click-outside';
import { fixedMenu, type FixedMenuAlign } from '../../ui/fixed-menu';

/** Text, or a template for something richer: React's `ReactNode`. */
export type MenuContent = string | TemplateRef<unknown>;

export interface MenuEntry {
  /** Stable key; also the entry's `data-action`. */
  key: string;
  label: MenuContent;
  /** Runs when the entry is chosen. Not called for an entry with `children`. */
  onSelect?: () => void;
  disabled?: boolean;
  /** Drawn in the destructive colour (Delete). */
  destructive?: boolean;
  /** A submenu: choosing the entry shows these in its place. */
  children?: readonly MenuEntryLike[];
  /** A toggle: drawn as a `menuitemcheckbox` with a tick when true. Omit for an ordinary entry. */
  checked?: boolean;
}

export type MenuEntryLike = MenuEntry | false | null | undefined;

/** A visible menu button in place of the ⋮ glyph. */
export interface MenuTrigger {
  /** What the button shows. */
  content: MenuContent;
  /** The button's tooltip; defaults to the menu's `label`. */
  title?: string;
  /** The button's class; defaults to the ghost small button. */
  className?: string;
  /**
   * The button's accessible name when `content` does not say it (an icon);
   * omitted, the visible content names the button.
   */
  ariaLabel?: string;
}

const ENTRY_CLASS = 'block w-full text-left px-3 py-2 text-sm hover:qt-bg-muted disabled:opacity-50';

/** The entries a row declared, with the falsy ones dropped. */
export function presentEntries(entries: readonly MenuEntryLike[]): MenuEntry[] {
  return entries.filter((entry): entry is MenuEntry => Boolean(entry));
}

function enabledMenuItems(list: HTMLElement | null | undefined): HTMLButtonElement[] {
  return Array.from(
    list?.querySelectorAll<HTMLButtonElement>(
      'button:is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)',
    ) ?? [],
  );
}

/** An entry as the template draws it. */
interface DrawnEntry {
  entry: MenuEntry;
  hasSubmenu: boolean;
  isToggle: boolean;
  className: string;
}

/**
 * The ⋮ menu every folder-of-items browser row carries (items and folders
 * alike), stated once: the port of `ItemActionMenu`
 * (`components/item-browser/ItemActionMenu.tsx`).
 *
 * A row declares its actions as `MenuEntry` values; entries that are `false`,
 * `null` or `undefined` are dropped, so a row can write `manageable && { … }`
 * in its `computed`. With none left it draws nothing. The menu is fixed to
 * the viewport beside its button (`fixedMenu`, so a scrolling list cannot
 * clip it), and behaves as a WAI-ARIA menu button:
 *
 *   - opening it focuses the first enabled entry;
 *   - ↓ / ↑ move between enabled entries (wrapping), Home / End jump to the
 *     ends;
 *   - Escape closes it and returns focus to the button, swallowed in the
 *     capture phase, so an enclosing dialog stays open;
 *   - Tab, an outside click, a scroll outside the menu or a resize close it.
 *
 * Choosing an entry closes the menu, puts focus back on the button (a dialog
 * the action opens restores focus there when it closes), then runs it.
 *
 * An entry with `children` is a submenu, drilled into in place: choosing it,
 * or → on it, swaps the list for a *Back* entry and the children; ← or
 * *Back* returns, with focus on the entry that opened it. Closing the menu
 * forgets the level. An entry with `checked` set is a toggle: a
 * `menuitemcheckbox` with a tick in a fixed-width leading column.
 *
 * The button is a ⋮ by default; a `trigger` gives it visible content instead.
 *
 * @example
 * <qt-item-action-menu label="Actions for Lantern" [entries]="entries()" [disabled]="selecting()" />
 */
@Component({
  selector: 'qt-item-action-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #content let-value>
      @if (asTemplate(value); as template) {
        <ng-container [ngTemplateOutlet]="template" />
      } @else {{{ value }}}
    </ng-template>

    @if (topItems().length > 0) {
      <div #container class="relative" [class]="containerClass()">
        <button
          #anchor
          type="button"
          [class]="trigger()?.className ?? 'qt-button-ghost qt-button-sm'"
          [attr.aria-label]="buttonName()"
          [attr.title]="trigger()?.title ?? label()"
          aria-haspopup="menu"
          [attr.aria-expanded]="menu.open()"
          [disabled]="disabled()"
          (click)="toggle()"
          (keydown)="onButtonKeydown($event)"
        ><ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: trigger()?.content ?? '⋮' }" /></button>
        @if (menu.open()) {
          <div
            role="presentation"
            [style]="menu.style()"
            class="z-30 rounded border qt-border-default qt-bg-popover shadow-md"
            [class]="minWidthClass()"
            (keydown)="onMenuKeydown($event)"
          >
            <ul
              #list
              role="menu"
              [attr.aria-label]="menuName()"
              class="divide-y qt-border-default"
            >
              @if (parent()) {
                <li role="none">
                  <button
                    type="button"
                    role="menuitem"
                    data-action="menu-back"
                    tabindex="-1"
                    class="qt-text-secondary"
                    [class]="entryClass"
                    (click)="leaveSubmenu()"
                  ><span aria-hidden="true">‹ </span>Back</button>
                </li>
              }
              @for (drawn of items(); track drawn.entry.key) {
                <li role="none">
                  <button
                    type="button"
                    [attr.role]="drawn.isToggle ? 'menuitemcheckbox' : 'menuitem'"
                    [attr.aria-checked]="drawn.isToggle ? drawn.entry.checked : null"
                    [attr.data-action]="drawn.entry.key"
                    tabindex="-1"
                    [disabled]="drawn.entry.disabled ?? false"
                    [attr.aria-haspopup]="drawn.hasSubmenu ? 'menu' : null"
                    [class]="drawn.className"
                    (click)="choose(drawn)"
                  >@if (drawn.hasSubmenu) {<span
                      ><ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: drawn.entry.label }" /></span
                      ><span aria-hidden="true">›</span>} @else if (drawn.isToggle) {<span
                        aria-hidden="true"
                        class="inline-block w-4 flex-shrink-0 text-center"
                        data-menu-tick
                      >{{ drawn.entry.checked ? '✓' : '' }}</span
                      ><span><ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: drawn.entry.label }" /></span
                    >} @else {<ng-container [ngTemplateOutlet]="content" [ngTemplateOutletContext]="{ $implicit: drawn.entry.label }" />}</button>
                </li>
              }
            </ul>
          </div>
        }
      </div>
    }
  `,
})
export class ItemActionMenu {
  readonly entries = input.required<readonly MenuEntryLike[]>();
  /** The menu's accessible name (and the ⋮ button's). */
  readonly label = input('More actions');
  /** Show this instead of the ⋮ glyph. */
  readonly trigger = input<MenuTrigger>();
  /** Disable the button (a browser's select mode). */
  readonly disabled = input(false);
  /** Room the menu wants below its button before it opens upward. */
  readonly room = input<number>();
  /**
   * Which edge of the button the menu lines up with: `'end'` (default, a ⋮ at
   * a row's end) or `'start'` (a button near the left of the page).
   */
  readonly align = input<FixedMenuAlign>();
  /** Tailwind min-width of the menu. */
  readonly minWidthClass = input('min-w-[14rem]');
  /** Extra classes for the wrapper around the button (`h-full` for a trigger that fills its row). */
  readonly containerClass = input('');

  protected readonly entryClass = ENTRY_CLASS;

  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly anchor = viewChild<ElementRef<HTMLButtonElement>>('anchor');
  private readonly list = viewChild<ElementRef<HTMLUListElement>>('list');
  protected readonly menu = fixedMenu({
    container: this.container,
    anchor: this.anchor,
    room: this.room,
    align: this.align,
  });

  protected readonly topItems = computed(() => presentEntries(this.entries()));
  /** The submenu being shown, by its parent's key; only meaningful while open. */
  private readonly submenuKey = signal<string | null>(null);
  protected readonly parent = computed(() => {
    const key = this.submenuKey();
    return (this.menu.open() && key && this.topItems().find((entry) => entry.key === key && entry.children)) || null;
  });
  protected readonly items = computed<DrawnEntry[]>(() => {
    const parent = this.parent();
    return (parent ? presentEntries(parent.children ?? []) : this.topItems()).map((entry) => {
      const hasSubmenu = !parent && presentEntries(entry.children ?? []).length > 0;
      const isToggle = !hasSubmenu && entry.checked !== undefined;
      return {
        entry,
        hasSubmenu,
        isToggle,
        className: `${ENTRY_CLASS}${entry.destructive ? ' qt-text-destructive' : ''}${hasSubmenu ? ' flex items-center justify-between gap-2' : ''}${isToggle ? ' flex items-center gap-2' : ''}`,
      };
    });
  });
  protected readonly buttonName = computed(() => {
    const trigger = this.trigger();
    return trigger ? (trigger.ariaLabel ?? null) : this.label();
  });
  protected readonly menuName = computed(() => {
    const label = this.parent()?.label;
    return typeof label === 'string' ? label : this.label();
  });

  /** Where focus lands when the list changes: an entry's key, or the first enabled one. */
  private focusKey: string | null = null;

  constructor() {
    clickOutside({
      element: () => this.container()?.nativeElement,
      onClickOutside: () => this.menu.close(),
      enabled: this.menu.open,
      onEscape: () => () => this.closeAndRefocus(),
      escapeCapture: true,
    });

    // Opening the menu (or changing its level) puts focus on its first
    // enabled entry, or back on the entry a submenu was opened from, without
    // scrolling: the menu is fixed to the viewport, and a scroll the focus
    // provoked in an enclosing pane (a workspace tab) would close it again.
    const level = computed(() => this.parent()?.key ?? null);
    afterRenderEffect({
      write: () => {
        const open = this.menu.open();
        level();
        if (!open) return;
        const buttons = enabledMenuItems(untracked(this.list)?.nativeElement);
        const wanted = this.focusKey;
        this.focusKey = null;
        const target = (wanted && buttons.find((button) => button.dataset['action'] === wanted)) || buttons[0];
        target?.focus({ preventScroll: true });
      },
    });
  }

  protected asTemplate(value: MenuContent): TemplateRef<unknown> | null {
    return value instanceof TemplateRef ? value : null;
  }

  protected toggle(): void {
    this.submenuKey.set(null);
    this.menu.setOpen(!this.menu.open());
  }

  protected onButtonKeydown(event: KeyboardEvent): void {
    if (this.menu.open() || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    this.submenuKey.set(null);
    this.menu.setOpen(true);
  }

  protected onMenuKeydown(event: KeyboardEvent): void {
    const buttons = enabledMenuItems(this.list()?.nativeElement);
    if (buttons.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const at = buttons.indexOf(active as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = at < 0 ? 0 : (at + 1) % buttons.length;
        break;
      case 'ArrowUp':
        next = at < 0 ? buttons.length - 1 : (at - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = buttons.length - 1;
        break;
      case 'ArrowRight': {
        const key = active?.dataset['action'];
        if (!this.parent() && key && this.topItems().some((e) => e.key === key && e.children && !e.disabled)) {
          event.preventDefault();
          this.openSubmenu(key);
        }
        return;
      }
      case 'ArrowLeft':
        if (this.parent()) {
          event.preventDefault();
          this.leaveSubmenu();
        }
        return;
      case 'Tab':
        this.menu.close();
        return;
      default:
        return;
    }
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
  }

  protected choose({ entry, hasSubmenu }: DrawnEntry): void {
    if (hasSubmenu) {
      this.openSubmenu(entry.key);
      return;
    }
    this.closeAndRefocus();
    entry.onSelect?.();
  }

  protected leaveSubmenu(): void {
    this.focusKey = this.submenuKey();
    this.submenuKey.set(null);
  }

  private openSubmenu(key: string): void {
    this.focusKey = null;
    this.submenuKey.set(key);
  }

  private closeAndRefocus(): void {
    this.menu.close();
    this.anchor()?.nativeElement.focus();
  }
}
