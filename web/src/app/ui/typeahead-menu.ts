import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import { pointerMoved, typeaheadOptionId, type TypeaheadRow } from '@/lib/ui/typeahead';

export { typeaheadOptionId } from '@/lib/ui/typeahead';
export type { TypeaheadRow } from '@/lib/ui/typeahead';

/**
 * The shared typeahead menu surface: the port of `MenuPortal`
 * (`components/chat/lexical/typeahead/MenuPortal.tsx`).
 *
 * It draws the option list inside the anchor element its owner positions (the
 * editor's caret anchor, the emoji field's box over its input), and owns the
 * ARIA wiring that makes a menu driven from a field that keeps focus legible
 * to a screen reader. Surface classes are `qt-typeahead-*`. Dismissal and
 * keyboard handling belong to the owner, not here: focus never moves to the
 * menu.
 *
 * Mount it only while the menu is open (`@if`), with the anchor in hand.
 *
 * @example
 * @if (open() && anchor()) {
 *   <qt-typeahead-menu
 *     [anchor]="anchor()" [rows]="rows()" [selectedIndex]="highlight()"
 *     emptyLabel="No match" [listboxId]="listboxId"
 *     (selected)="pick($event)" (highlighted)="highlight.set($event)"
 *   />
 * }
 */
@Component({
  selector: 'qt-typeahead-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div #menu class="qt-typeahead-menu" [class]="menuClass()" role="listbox" [id]="listboxId()">
      @if (rows().length === 0) {
        <div class="qt-typeahead-empty">{{ emptyLabel() }}</div>
      } @else {
        @for (row of rows(); track row.key; let index = $index) {
          <!-- The field keeps focus throughout, so this is a pointer affordance
               on a listbox option, not a focusable control; the keyboard path
               is the owner's own key handling. -->
          <div
            [id]="optionId(index)"
            role="option"
            [attr.aria-selected]="index === selectedIndex()"
            class="qt-typeahead-option"
            [class.qt-typeahead-option-active]="index === selectedIndex()"
            (mousedown)="press($event, index)"
            (mousemove)="point($event, index)"
          >
            @if (row.glyph !== undefined) {
              <span class="qt-typeahead-option-glyph" aria-hidden="true">{{ row.glyph }}</span>
            }
            <span class="qt-typeahead-option-label">{{ row.label }}</span>
            @if (row.detail !== undefined) {
              <span class="qt-typeahead-option-detail">{{ row.detail }}</span>
            }
          </div>
        }
      }
    </div>
  `,
})
export class TypeaheadMenu {
  /** The element the menu is drawn in, positioned by its owner. */
  readonly anchor = input.required<HTMLElement | null>();
  readonly rows = input.required<TypeaheadRow[]>();
  /** Index of the highlighted row, or null when nothing is highlighted. */
  readonly selectedIndex = input.required<number | null>();
  /** Shown when `rows` is empty. */
  readonly emptyLabel = input.required<string>();
  /** `id` of the listbox, referenced by the field's `aria-activedescendant`. */
  readonly listboxId = input.required<string>();
  /**
   * An extra class on the menu surface, for an owner whose rows need a
   * different shape (the document menu's long paths want a wider menu).
   */
  readonly menuClass = input('');
  /**
   * The element that keeps focus while the menu is open (an editor's
   * contenteditable). Focus never moves to the menu, so this element must
   * advertise the active option itself. A field that binds its own ARIA
   * attributes leaves this out.
   */
  readonly activeDescendantTarget = input<HTMLElement | null>();

  /** A row was pressed; carries its index. */
  readonly selected = output<number>();
  /** The pointer moved over a row that is not the highlighted one; carries its index. */
  readonly highlighted = output<number>();

  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');

  private readonly activeId = computed(() => {
    const selectedIndex = this.selectedIndex();
    return selectedIndex !== null && this.rows()[selectedIndex] ? typeaheadOptionId(this.listboxId(), selectedIndex) : null;
  });

  /** The menu as last placed: it lives outside this component's element, so it is removed by hand. */
  private placed: HTMLElement | null = null;

  constructor() {
    afterRenderEffect(() => {
      const menu = this.menu().nativeElement;
      const anchor = this.anchor();
      // What changes the menu's size is read here, so it is measured again
      // after each such render (the row list changes on every keystroke).
      this.rows();
      this.emptyLabel();
      this.menuClass();
      this.placed = menu;
      if (!anchor) return;
      if (menu.parentElement !== anchor) anchor.appendChild(menu);

      // Flip the menu above the anchor when there is no room below it. This
      // is not a nicety: the Salon composer sits at the bottom of the window,
      // so a menu that only ever opens downward is clipped by the viewport
      // every single time. Written as attributes, not state: it is a
      // measurement of what was just drawn.
      const anchorRect = anchor.getBoundingClientRect();
      const roomBelow = window.innerHeight - anchorRect.bottom;
      const flipUp = roomBelow < menu.offsetHeight && anchorRect.top > roomBelow;
      menu.setAttribute('data-placement', flipUp ? 'above' : 'below');

      // Same story horizontally: an anchor near the right edge would push a
      // left-aligned menu off-screen.
      const overflowsRight = anchorRect.left + menu.offsetWidth > window.innerWidth;
      menu.setAttribute('data-align', overflowsRight ? 'right' : 'left');
    });

    // Angular removes the menu with its own element, but the menu is no
    // longer inside it once placed in the anchor.
    inject(DestroyRef).onDestroy(() => this.placed?.remove());

    // Keep the keyboard row in view: a long list scrolls.
    afterRenderEffect(() => {
      const activeId = this.activeId();
      if (!activeId) return;
      const row = this.menu().nativeElement.ownerDocument.getElementById(activeId);
      row?.scrollIntoView?.({ block: 'nearest' });
    });

    effect((onCleanup) => {
      const target = this.activeDescendantTarget();
      if (!target) return;
      const activeId = this.activeId();

      if (activeId) {
        target.setAttribute('aria-activedescendant', activeId);
        target.setAttribute('aria-controls', this.listboxId());
        target.setAttribute('aria-expanded', 'true');
      } else {
        target.removeAttribute('aria-activedescendant');
      }

      // Clear when the menu goes too: closing must not leave the field
      // claiming an expanded listbox that no longer exists.
      onCleanup(() => {
        target.removeAttribute('aria-activedescendant');
        target.removeAttribute('aria-controls');
        target.removeAttribute('aria-expanded');
      });
    });
  }

  protected optionId(index: number): string {
    return typeaheadOptionId(this.listboxId(), index);
  }

  protected point(event: MouseEvent, index: number): void {
    if (pointerMoved(event) && index !== this.selectedIndex()) this.highlighted.emit(index);
  }

  protected press(event: MouseEvent, index: number): void {
    // Stop the field losing its selection before the owner can act on it.
    event.preventDefault();
    this.selected.emit(index);
  }
}
