/**
 * Where an editor typeahead draws its menu: `qt-typeahead-menu`
 * (`../../ui/typeahead-menu`, the port of `MenuPortal`) inside an anchor this
 * file keeps over the trigger's text.
 *
 * React is handed its anchor by `LexicalTypeaheadMenuPlugin`, which puts a box
 * on the window over the trigger and keeps it there. Without React there is
 * no such thing, so this is that half: one fixed box on the window's own container,
 * placed from the trigger's coordinates, holding the one Angular menu
 * component. The menu is created when it opens and destroyed when it closes,
 * so the ARIA it writes on the editable (`aria-activedescendant`,
 * `aria-controls`, `aria-expanded`) goes with it.
 *
 * An editor plugin is not a component, so the menu is made with
 * `createComponent` in the injector the editor hands over, and rendered at
 * once on every change: the option under Enter is always the one on screen.
 */

import { ApplicationRef, createComponent, type ComponentRef, type EnvironmentInjector } from '@angular/core';

import type { IconName } from '@/lib/icons/registry';

import { windowContainer } from '../../ui/dialog-layer';
import { TypeaheadMenu, type TypeaheadRow } from '../../ui/typeahead-menu';

/** One row of an editor typeahead's menu. */
export interface TypeaheadMenuRow extends TypeaheadRow {
  /**
   * A leading icon instead of a text glyph, as React's `/` and `#` menus draw
   * (`<Icon name=… className="w-4 h-4" />`). Wins over `glyph`.
   */
  icon?: IconName;
}

/** Where the trigger's text is, in the window's coordinates. */
export interface TriggerBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TypeaheadMenuModel {
  rows: readonly TypeaheadMenuRow[];
  /** The highlighted row, or null when there is none. */
  selectedIndex: number | null;
  emptyLabel: string;
  listboxId: string;
  menuClass: string;
}

export interface TypeaheadMenuHostOptions {
  injector: EnvironmentInjector;
  /** The editable that keeps focus while the menu is open. */
  target: HTMLElement;
  /** A row was pressed. */
  selected: (index: number) => void;
  /** The pointer entered a row. */
  highlighted: (index: number) => void;
}

export class TypeaheadMenuHost {
  private anchor: HTMLDivElement | null = null;
  private menu: ComponentRef<TypeaheadMenu> | null = null;

  constructor(private readonly options: TypeaheadMenuHostOptions) {}

  get isOpen(): boolean {
    return this.menu !== null;
  }

  /** Draw the menu, opening it if it is shut. */
  show(model: TypeaheadMenuModel, box: TriggerBox): void {
    const menu = this.menu ?? this.open();
    if (!menu) return;
    this.place(box);

    menu.setInput(
      'rows',
      // The menu draws a glyph only where a row has one; an icon row asks for
      // the (empty) glyph box and the icon is put in it below.
      model.rows.map((row) => (row.icon === undefined ? row : { ...row, glyph: '' })),
    );
    menu.setInput('selectedIndex', model.selectedIndex);
    menu.setInput('emptyLabel', model.emptyLabel);
    menu.setInput('listboxId', model.listboxId);
    menu.setInput('menuClass', model.menuClass);
    menu.changeDetectorRef.detectChanges();
    this.drawIcons(model.rows);
  }

  /** Move the anchor over the trigger's text. */
  place(box: TriggerBox): void {
    const anchor = this.anchor;
    if (!anchor) return;
    anchor.style.left = `${box.left}px`;
    anchor.style.top = `${box.top}px`;
    anchor.style.width = `${box.width}px`;
    anchor.style.height = `${box.height}px`;
  }

  /** Close the menu; the editable's ARIA state goes with it. */
  hide(): void {
    const menu = this.menu;
    if (menu) {
      this.menu = null;
      this.options.injector.get(ApplicationRef).detachView(menu.hostView);
      menu.destroy();
    }
    this.anchor?.remove();
    this.anchor = null;
  }

  private open(): ComponentRef<TypeaheadMenu> | null {
    const container = windowContainer();
    if (!container) return null;
    const document = container.ownerDocument;

    // Fixed, so the coordinates the trigger's range reports (the window's) are usable
    // as they are and no ancestor's overflow clips the menu.
    const anchor = document.createElement('div');
    anchor.style.position = 'fixed';
    // The editor keeps focus and its selection whatever part of the menu is
    // pressed (a row, the scrollbar, the empty message).
    anchor.addEventListener('mousedown', (event) => event.preventDefault());
    const hostElement = document.createElement('qt-typeahead-menu');
    anchor.appendChild(hostElement);
    container.appendChild(anchor);

    const menu = createComponent(TypeaheadMenu, { environmentInjector: this.options.injector, hostElement });
    menu.setInput('anchor', anchor);
    menu.setInput('activeDescendantTarget', this.options.target);
    menu.instance.selected.subscribe((index) => this.options.selected(index));
    menu.instance.highlighted.subscribe((index) => this.options.highlighted(index));
    this.options.injector.get(ApplicationRef).attachView(menu.hostView);

    this.anchor = anchor;
    this.menu = menu;
    return menu;
  }

  /**
   * Put each icon row's icon in its glyph box: the element `qt-icon` draws
   * (`ui/icon.ts`), decorative. A row's element stays with its key, so an
   * icon already drawn is only checked.
   */
  private drawIcons(rows: readonly TypeaheadMenuRow[]): void {
    const anchor = this.anchor;
    if (!anchor || rows.every((row) => row.icon === undefined)) return;
    const options = anchor.querySelectorAll<HTMLElement>('[role="option"]');
    rows.forEach((row, index) => {
      const box = options[index]?.querySelector<HTMLElement>('.qt-typeahead-option-glyph');
      if (!box || row.icon === undefined) return;
      let icon = box.querySelector<HTMLElement>('.qt-icon');
      if (!icon) {
        icon = anchor.ownerDocument.createElement('span');
        icon.className = 'qt-icon w-4 h-4';
        icon.setAttribute('aria-hidden', 'true');
        box.appendChild(icon);
      }
      if (icon.getAttribute('data-icon') !== row.icon) icon.setAttribute('data-icon', row.icon);
    });
  }
}
