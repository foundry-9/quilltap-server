/**
 * Keyboard use of a search box's results: the one helper behind the search
 * bar's input and the search dialog's input (#517). The port of
 * `components/search/use-result-navigation.ts`.
 *
 * The input is a combobox over a listbox. Every row a person could pick is a
 * `role="option"` element with a stable id, inside the element `list`
 * answers with: the results, each group's "Show all" row, and the open chat's
 * matches. The helper reads them from the DOM in display order when a key is
 * pressed, so it never has to know what kinds of row there are.
 *
 * - Down and Up move the active row, wrapping at either end; with the list
 *   closed they open it.
 * - Home and End jump to the first and last row while the list is open.
 * - Enter opens the active row. With no active row it opens the first row
 *   when results for the term in the box are shown, and otherwise searches.
 * - Escape is the caller's.
 *
 * Opening a row is a real click on it, so a key does exactly what a pointer
 * does: a result's link, a document's open-in-chat upgrade, a "Show all" row.
 */

import { Directive, computed, input, signal, type Signal } from '@angular/core';

export interface ResultNavigationOptions {
  /** The element holding every option (the listbox). */
  list: () => HTMLElement | null | undefined;
  /** The listbox's id, for `aria-controls`. */
  listboxId: string;
  /** Whether the results are on screen (read as a signal). */
  isOpen: () => boolean;
  /**
   * The active row is forgotten when this changes: a new term in the box, a
   * new search or a new filter (read as a signal).
   */
  resetKey: () => string;
  /** True when the rows on screen are the results for the term in the box. */
  resultsCurrent: () => boolean;
  /** Search for the term in the box now. */
  searchNow: () => void;
  /** Show the results, when an arrow key is pressed while they are hidden. */
  onOpen?: () => void;
}

export interface ResultNavigation {
  /** The listbox's id. */
  readonly listboxId: string;
  /** Whether the results are on screen. */
  readonly isOpen: Signal<boolean>;
  /** The id of the active option, or null. */
  readonly activeId: Signal<string | null>;
  /** The input's `aria-activedescendant`: the active option while the list is open. */
  readonly activeDescendant: Signal<string | null>;
  /** Call from the input's key handler; true when the key was handled. */
  onKeyDown(event: KeyboardEvent): boolean;
}

/**
 * A stable DOM id for an option: the listbox's id plus the parts that name
 * the row, with anything an id should not hold replaced.
 */
export function searchOptionId(listboxId: string, ...parts: string[]): string {
  return [listboxId, ...parts].join('-').replace(/[^A-Za-z0-9_:-]/g, '_');
}

let nextListboxId = 0;

/** One listbox id per call, under `prefix` (React's `useId`). */
export function mintListboxId(prefix: string): string {
  return `${prefix}-${++nextListboxId}`;
}

export function resultNavigation(options: ResultNavigationOptions): ResultNavigation {
  const { list, listboxId, searchNow, onOpen } = options;
  // The active row belongs to the key it was chosen under; a new key reads as
  // "no active row" without an effect to clear it.
  const active = signal<{ key: string; id: string } | null>(null);
  const isOpen = computed(() => options.isOpen());
  const activeId = computed(() => {
    const chosen = active();
    return chosen && chosen.key === options.resetKey() ? chosen.id : null;
  });
  const activeDescendant = computed(() => (isOpen() ? activeId() : null));

  const rowsNow = (): HTMLElement[] => {
    const element = list();
    return element ? Array.from(element.querySelectorAll<HTMLElement>('[role="option"]')) : [];
  };

  const activate = (option: HTMLElement) => {
    active.set({ key: options.resetKey(), id: option.id });
    // jsdom has no scrollIntoView.
    option.scrollIntoView?.({ block: 'nearest' });
  };

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (event.isComposing) return false;

    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (!isOpen()) {
          onOpen?.();
          return true;
        }
        const rows = rowsNow();
        if (rows.length === 0) return true;
        const current = activeId();
        const at = current ? rows.findIndex((row) => row.id === current) : -1;
        const next = event.key === 'ArrowDown' ? (at + 1) % rows.length : at <= 0 ? rows.length - 1 : at - 1;
        activate(rows[next]);
        return true;
      }
      case 'Home':
      case 'End': {
        if (!isOpen()) return false;
        const rows = rowsNow();
        if (rows.length === 0) return false;
        event.preventDefault();
        activate(event.key === 'Home' ? rows[0] : rows[rows.length - 1]);
        return true;
      }
      case 'Enter': {
        event.preventDefault();
        const rows = isOpen() ? rowsNow() : [];
        const current = activeId();
        const chosen = current ? rows.find((row) => row.id === current) : undefined;
        if (chosen) {
          chosen.click();
          return true;
        }
        if (options.resultsCurrent() && rows.length > 0) {
          rows[0].click();
          return true;
        }
        searchNow();
        return true;
      }
      default:
        return false;
    }
  };

  return { listboxId, isOpen, activeId, activeDescendant, onKeyDown };
}

/**
 * The combobox attributes of a search input, from its navigation: React's
 * `{...navigation.comboboxProps}`. The keys stay the component's, because it
 * may answer more of them (the bar's Escape).
 */
@Directive({
  selector: 'input[qtResultNavigation]',
  host: {
    role: 'combobox',
    'aria-autocomplete': 'list',
    '[attr.aria-expanded]': 'navigation().isOpen()',
    '[attr.aria-controls]': 'navigation().listboxId',
    '[attr.aria-activedescendant]': 'navigation().activeDescendant()',
  },
})
export class ResultNavigationCombobox {
  readonly navigation = input.required<ResultNavigation>({ alias: 'qtResultNavigation' });
}
