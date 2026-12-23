import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { LexicalEditor } from 'lexical';

import { findByCodePoint, searchChars } from '@/lib/char-insert/search';
import type { CharEntry, CharIndex, CharProfile } from '@/lib/char-insert/types';

import { CharRecents } from '../../ui/char-recents';
import { clickOutside } from '../../ui/click-outside';
import { insertCharAtSelection } from './insert-char';

/** Cells per row. Arrow-key navigation is computed from this, so keep them in step. */
const COLUMNS = 8;

/** Results shown for a non-empty query. Generous: this surface is for browsing. */
const SEARCH_LIMIT = 64;

/** One cell, with its place in the grid's visual order: the space the arrow keys move through. */
interface CharCell {
  entry: CharEntry;
  position: number;
}

interface CharSection {
  key: string;
  label: string;
  rows: CharCell[][];
}

/** Number `entries` from `start` and lay them out in rows. */
function rowsOf(entries: CharEntry[], start: number): CharCell[][] {
  const rows: CharCell[][] = [];
  for (let i = 0; i < entries.length; i += COLUMNS) {
    rows.push(entries.slice(i, i + COLUMNS).map((entry, column) => ({ entry, position: start + i + column })));
  }
  return rows;
}

/**
 * The browsable half of character insertion, shared by both profiles: the
 * port of `CharPickerPanel` (`components/chat/char-insert/CharPickerPanel.tsx`).
 * A search field over the engine the inline typeahead uses, a Recently used
 * row, and a grid grouped by the dataset's own categories (emoji groups, or
 * Unicode blocks). Nothing here knows which profile it has.
 *
 * The toolbar button that opens it supplies the profile and mounts this only
 * while open (`@if`), inside a positioned element: the panel hangs above it. A
 * press outside closes it, as does Escape; a press on `toggle` (the button)
 * is left to the button, so pressing it again closes rather than reopens.
 *
 * A pick is inserted at the caret of `editor` when one is given, and announced
 * through `picked` either way; `closed` follows.
 *
 * The formatting toolbar is drawn only while composing or editing a document,
 * so the buttons that open this are a convenience. The typed triggers are the
 * main way in and are always there.
 *
 * @example
 * @if (open()) {
 *   <qt-char-picker-panel [profile]="profile" [editor]="editor()" [toggle]="button" (closed)="open.set(false)" />
 * }
 */
@Component({
  selector: 'qt-char-picker-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'absolute bottom-full left-0 z-50 mb-1' },
  template: `
    <div class="qt-popover qt-emoji-picker">
      <input
        #search
        type="text"
        class="qt-input qt-emoji-picker-search"
        [value]="query()"
        [placeholder]="profile().ui.searchPlaceholder"
        [attr.aria-label]="profile().ui.searchAriaLabel"
        (input)="handleSearch($event)"
        (keydown)="handleSearchKeyDown($event)"
      />

      @if (failed()) {
        <div class="qt-emoji-picker-message">{{ profile().ui.failedLabel }}</div>
      } @else if (!index()) {
        <div class="qt-emoji-picker-message">{{ profile().ui.loadingLabel }}</div>
      } @else if (sections().length === 0) {
        <div class="qt-emoji-picker-message">{{ profile().ui.emptyLabel }}</div>
      } @else {
        <div class="qt-emoji-picker-grid" role="grid" [attr.aria-label]="profile().ui.gridLabel">
          @for (section of sections(); track section.key) {
            <div role="rowgroup">
              <div class="qt-emoji-picker-group-header" role="presentation">{{ section.label }}</div>
              @for (row of section.rows; track row[0].entry.char) {
                <div role="row" class="qt-emoji-picker-row">
                  @for (cell of row; track cell.entry.char) {
                    <!-- Roving tabindex: one stop for the whole grid, then the
                         arrow keys within it. The dataset's name is the cell's
                         label, for a screen reader. -->
                    <button
                      type="button"
                      role="gridcell"
                      class="qt-emoji-picker-cell"
                      [attr.tabindex]="cell.position === activeIndex() ? 0 : -1"
                      [attr.aria-label]="cell.entry.name"
                      [attr.title]="cell.entry.name"
                      (mousedown)="$event.preventDefault()"
                      (click)="commit(cell.entry)"
                      (focus)="activeIndex.set(cell.position)"
                      (keydown)="handleGridKeyDown($event, cell.position)"
                    >
                      {{ cell.entry.char }}
                    </button>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class CharPickerPanel {
  /** Which dataset to browse. */
  readonly profile = input.required<CharProfile>();
  /** The editor a pick is inserted into. Without one, the owner inserts on `picked`. */
  readonly editor = input<LexicalEditor | null>(null);
  /** The button that opens and closes the panel, so pressing it again closes rather than reopens. */
  readonly toggle = input<HTMLElement | null>(null);

  /** A character was picked; carries it. */
  readonly picked = output<string>();
  /** The panel asks to be closed: a pick, a press outside, Escape. */
  readonly closed = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly charRecents = inject(CharRecents);
  private readonly searchField = viewChild.required<ElementRef<HTMLInputElement>>('search');

  protected readonly query = signal('');
  protected readonly activeIndex = signal(0);
  protected readonly failed = signal(false);
  protected readonly index = signal<CharIndex | null>(null);

  private readonly byChar = computed(() => {
    const index = this.index();
    if (!index) return new Map<string, CharEntry>();
    return new Map(index.entries.map((entry) => [entry.char, entry]));
  });

  /** The profile's recents. The list is made on first asking, which a computation may not do itself. */
  private readonly recents = computed(() => {
    const profile = this.profile();
    return untracked(() => this.charRecents.read(profile))();
  });

  protected readonly sections = computed<CharSection[]>(() => {
    const index = this.index();
    if (!index) return [];
    const profile = this.profile();

    const trimmed = this.query().trim();
    if (trimmed.length > 0) {
      const found = searchChars(index, trimmed, SEARCH_LIMIT);

      // `u+2192` typed into the search field resolves arithmetically, so the
      // picker reaches characters the curation dropped just as the typeahead
      // does.
      const direct = profile.codePointQueries ? findByCodePoint(index, trimmed) : null;
      const entries = direct ? [direct, ...found.filter((entry) => entry.char !== direct.char)] : found;

      return entries.length > 0 ? [{ key: 'results', label: 'Results', rows: rowsOf(entries, 0) }] : [];
    }

    const result: CharSection[] = [];
    let position = 0;
    const add = (key: string, label: string, entries: CharEntry[]) => {
      if (entries.length === 0) return;
      result.push({ key, label, rows: rowsOf(entries, position) });
      position += entries.length;
    };

    // A recent saved from an older dataset may carry a trailing U+FE0F the
    // current one has dropped (emoji dataset v2 did, for 152 emoji); it still
    // names the same entry. The Set drops the pair when both spellings are saved.
    const byChar = this.byChar();
    add('recents', 'Recently used', [
      ...new Set(
        this.recents()
          .map((char) => byChar.get(char) ?? (char.endsWith('\uFE0F') ? byChar.get(char.slice(0, -1)) : undefined))
          .filter((entry): entry is CharEntry => entry !== undefined),
      ),
    ]);

    for (const slug of index.groups) {
      add(
        slug,
        profile.groupLabels[slug] ?? slug,
        index.entries.filter((entry) => entry.group === slug),
      );
    }

    return result;
  });

  /** Every cell in visual order. */
  private readonly flatEntries = computed(() =>
    this.sections().flatMap((section) => section.rows.flatMap((row) => row.map((cell) => cell.entry))),
  );

  constructor() {
    clickOutside({
      element: () => this.host.nativeElement,
      onClickOutside: () => this.closed.emit(),
      onEscape: () => () => this.closed.emit(),
      exclude: () => [this.toggle()],
    });

    // The search field is where a picker opens.
    afterNextRender(() => this.searchField().nativeElement.focus());

    // The dataset is fetched on first open only: an instance that never opens
    // the picker and never types the opener never pays for it.
    effect((onCleanup) => {
      const profile = this.profile();
      const loaded = profile.loader.getLoaded();
      this.index.set(loaded);
      this.failed.set(false);
      if (loaded) return;

      let cancelled = false;
      void profile.loader.load().then((fresh) => {
        if (cancelled) return;
        if (fresh) this.index.set(fresh);
        else this.failed.set(true);
      });
      onCleanup(() => {
        cancelled = true;
      });
    });
  }

  protected handleSearch(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.activeIndex.set(0);
  }

  protected commit(entry: CharEntry): void {
    const editor = this.editor();
    if (editor) insertCharAtSelection(editor, this.profile(), entry.char, this.charRecents);
    this.picked.emit(entry.char);
    this.closed.emit();
  }

  private focusCell(next: number): void {
    this.activeIndex.set(next);
    this.host.nativeElement.querySelectorAll<HTMLButtonElement>('.qt-emoji-picker-cell')[next]?.focus();
  }

  protected handleGridKeyDown(event: KeyboardEvent, current: number): void {
    const last = this.flatEntries().length - 1;
    let next: number | null = null;

    if (event.key === 'ArrowRight') next = Math.min(current + 1, last);
    else if (event.key === 'ArrowLeft') next = Math.max(current - 1, 0);
    else if (event.key === 'ArrowDown') next = Math.min(current + COLUMNS, last);
    else if (event.key === 'ArrowUp') {
      // Stepping off the top row returns to the search field rather than
      // trapping the keyboard inside the grid.
      if (current - COLUMNS < 0) {
        event.preventDefault();
        this.searchField().nativeElement.focus();
        return;
      }
      next = current - COLUMNS;
    } else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;

    if (next === null) return;
    event.preventDefault();
    this.focusCell(next);
  }

  protected handleSearchKeyDown(event: KeyboardEvent): void {
    const entries = this.flatEntries();
    if (event.key === 'ArrowDown' && entries.length > 0) {
      event.preventDefault();
      this.focusCell(0);
      return;
    }
    if (event.key === 'Enter' && entries.length > 0) {
      event.preventDefault();
      this.commit(entries[0]);
    }
  }
}
