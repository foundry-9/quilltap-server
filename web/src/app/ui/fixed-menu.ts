import { computed, effect, ElementRef, signal, untracked, type Signal } from '@angular/core';

import { fixedMenuPlacement, type FixedMenuAlign, type FixedMenuStyle } from '@/lib/ui/fixed-menu';

// The placement arithmetic lives in `lib/ui/fixed-menu.ts`, shared with the
// React UI.
export { fixedMenuPlacement, type FixedMenuAlign, type FixedMenuStyle };

const DEFAULT_ROOM = 340;

/** An element, or where to find one: a `viewChild` signal fits. */
type ElementSource = () => ElementRef<HTMLElement> | HTMLElement | null | undefined;

export interface FixedMenuOptions {
  /**
   * Wraps the button and the menu; scrolling inside it (the menu's own
   * overflow) does not close the menu.
   */
  container: ElementSource;
  /** The button the menu opens from. */
  anchor: ElementSource;
  /**
   * Room the menu wants below its button before it opens upward instead. A
   * function is read each time the menu opens (a component's input).
   */
  room?: number | (() => number | undefined);
  /**
   * `'end'` (default) right-aligns the menu to its button; `'start'`
   * left-aligns it, for a button near the left of the page. A function is
   * read each time the menu opens.
   */
  align?: FixedMenuAlign | (() => FixedMenuAlign | undefined);
}

export interface FixedMenu {
  /** Where the menu sits, in pixels; null while closed. */
  readonly menuStyle: Signal<FixedMenuStyle | null>;
  /** The same placement, ready for the menu's `[style]`; null while closed. */
  readonly style: Signal<Record<string, string> | null>;
  readonly open: Signal<boolean>;
  /** Open (placed beside the button) or close; opening with no button stays closed. */
  setOpen: (open: boolean) => void;
  close: () => void;
}

function elementOf(source: ElementSource): HTMLElement | null {
  const found = untracked(source);
  return (found instanceof ElementRef ? found.nativeElement : found) ?? null;
}

const px = (value: number): string => `${value}px`;

/**
 * A ⋮-style menu fixed to the viewport beside its button: the port of
 * `useFixedMenu` (`hooks/useFixedMenu.ts`).
 *
 * A menu positioned `absolute` inside a scrolling list is clipped by that list
 * and painted under whatever sits below it (a dialog footer, the next row).
 * Fixing it to the viewport lets it escape both; it opens upward when the room
 * below is short and the room above is longer. A fixed menu would drift from
 * its button, so any scroll outside the container, or a resize, closes it.
 *
 * An ancestor with a `transform`, `filter`, `backdrop-filter`, `perspective`,
 * paint/layout containment or a matching `will-change` captures
 * `position: fixed`: the menu is then placed against that ancestor's box, not
 * the viewport, and the placement subtracts its offset, so a menu in the
 * character page's blurred sticky header still lands beside its button. (The
 * `qt-card` rule that lifts a card with an open popup also clears its hover
 * transform, so give the button `aria-haspopup` and `aria-expanded`.)
 *
 * The menu is right-aligned to its button by default (a ⋮ at the end of a
 * row). A button near the LEFT of the page, such as the character page's
 * avatar, asks for `align: 'start'` instead, so the menu runs rightward from
 * the button's left edge rather than under the navigation rail (#464).
 *
 * Call it in an injection context.
 *
 * @example
 * private readonly container = viewChild<ElementRef<HTMLElement>>('container');
 * private readonly button = viewChild<ElementRef<HTMLElement>>('button');
 * protected readonly menu = fixedMenu({ container: this.container, anchor: this.button });
 * // template:
 * // <div #container>
 * //   <button #button type="button" aria-label="More actions" aria-haspopup="menu"
 * //     [attr.aria-expanded]="menu.open()" (click)="menu.setOpen(!menu.open())"></button>
 * //   @if (menu.open()) { <div role="menu" [style]="menu.style()">…</div> }
 * // </div>
 */
export function fixedMenu(options: FixedMenuOptions): FixedMenu {
  const { container, anchor } = options;
  const room = () => (typeof options.room === 'function' ? untracked(options.room) : options.room) ?? DEFAULT_ROOM;
  const align = () => (typeof options.align === 'function' ? untracked(options.align) : options.align) ?? 'end';
  const menuStyle = signal<FixedMenuStyle | null>(null);
  const open = computed(() => menuStyle() !== null);

  const close = () => menuStyle.set(null);
  const setOpen = (next: boolean) => {
    const button = next ? elementOf(anchor) : null;
    menuStyle.set(button ? fixedMenuPlacement(button, room(), align()) : null);
  };

  // The listeners exist only while the menu is open.
  effect((onCleanup) => {
    if (!open()) return;
    const onScroll = (event: Event) => {
      const within = elementOf(container);
      if (within && event.target instanceof Node && within.contains(event.target)) return;
      close();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    onCleanup(() => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    });
  });

  // React writes a number in an inline style as pixels; a `[style]` binding
  // takes text, so the unit is added here.
  const style = computed<Record<string, string> | null>(() => {
    const placed = menuStyle();
    if (!placed) return null;
    const css: Record<string, string> = {
      position: placed.position,
      'max-height': px(placed.maxHeight),
      'overflow-y': placed.overflowY,
    };
    if (placed.left !== undefined) css['left'] = px(placed.left);
    if (placed.right !== undefined) css['right'] = px(placed.right);
    if (placed.top !== undefined) css['top'] = px(placed.top);
    if (placed.bottom !== undefined) css['bottom'] = px(placed.bottom);
    return css;
  });

  return { menuStyle: menuStyle.asReadonly(), style, open, setOpen, close };
}
