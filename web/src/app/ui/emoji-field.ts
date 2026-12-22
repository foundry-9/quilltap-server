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
  signal,
  viewChild,
} from '@angular/core';

import { MENU_LIMIT, convertWholeShortcode, textBeforeCaret, type ActiveTrigger } from '@/lib/char-insert/field';
import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { findByAlias, searchChars } from '@/lib/char-insert/search';
import { findTrigger } from '@/lib/char-insert/trigger';
import type { CharEntry, CharIndex } from '@/lib/char-insert/types';
import { GLYPH_EMOJI_MAX } from '@/lib/schemas/glyph.types';

import { draftOf } from '../data/draft';
import { CharRecents } from './char-recents';
import { windowContainer } from './dialog-layer';
import { TypeaheadMenu, typeaheadOptionId, type TypeaheadRow } from './typeahead-menu';

const PROFILE = EMOJI_PROFILE;

let nextEmojiFieldId = 0;

/**
 * A plain text input that expects an emoji (a tag's emoji, a group's or
 * project's icon, an Inventory object's or Atlas entry's emoji), with the
 * Salon composer's `:shortcode:` typeahead attached: the port of `EmojiField`
 * (`components/ui/emoji-field.tsx`).
 *
 * This is an adapter over the character-insertion engine (`lib/char-insert/`).
 * Every decision (where a trigger starts, which entries match, in what order,
 * what an exact shortcode is) is the engine's, under `EMOJI_PROFILE`. This
 * file asks the questions and applies the answers to an `<input>`:
 *
 * - `:` plus two query characters opens the menu (ten rows, scrolling with
 *   the keyboard); ↑ / ↓ move, Enter or Tab pick, Escape closes and keeps the
 *   text. While the menu is open those keys stop here: Enter does not submit
 *   the form and Escape does not close a surrounding dialog.
 * - Typing the closing `:` on an exact shortcode replaces `:smile:` with 😄
 *   at once, menu or no menu.
 * - The index loads on the first trigger, not when the field is drawn; if it
 *   cannot load, the field is an ordinary text input.
 * - Nothing fires during IME composition.
 * - Always on: the `composerEmoji` setting governs the composer, not a field
 *   whose whole purpose is an emoji.
 *
 * The value is a draft (`draftOf`) committed on blur or Enter (menu closed),
 * never per keystroke. On commit a value that is exactly an open shortcode
 * with an exact match (`:smile`) is converted; anything else within
 * `GLYPH_EMOJI_MAX` is saved as typed (`★` and `A` are allowed). A value over
 * the cap is not saved, and the field says so.
 *
 * @example
 * <qt-emoji-field [value]="tag.emoji ?? ''" ariaLabel="Emoji" (committed)="saveEmoji($event)" />
 */
@Component({
  selector: 'qt-emoji-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TypeaheadMenu],
  host: { class: 'contents' },
  template: `
    <input
      #field
      [attr.id]="inputId() ?? null"
      type="text"
      role="combobox"
      aria-autocomplete="list"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="open() ? listboxId : null"
      [attr.aria-activedescendant]="activeId()"
      [attr.aria-label]="ariaLabel() ?? null"
      [attr.aria-describedby]="describedBy()"
      [attr.aria-invalid]="overLimit() ? 'true' : null"
      autocomplete="off"
      spellcheck="false"
      [value]="draft.value()"
      [placeholder]="placeholder() ?? '😀'"
      [disabled]="disabled()"
      [class]="inputClass()"
      (input)="handleInput($event)"
      (compositionend)="evaluate(field)"
      (keydown)="handleKeyDown($event)"
      (blur)="handleBlur()"
    />
    @if (overLimit()) {
      <p [id]="errorId" class="qt-text-xs qt-text-destructive mt-1" role="alert">
        An emoji may be at most {{ emojiMax }} characters.
      </p>
    }
    @if (open() && anchor()) {
      <qt-typeahead-menu
        [anchor]="anchor()"
        [rows]="menuRows()"
        [selectedIndex]="rows().length > 0 ? highlight() : null"
        [emptyLabel]="emptyLabel"
        [listboxId]="listboxId"
        (selected)="pick($event)"
        (highlighted)="highlight.set($event)"
      />
    }
  `,
})
export class EmojiField {
  /** The stored emoji (`''` for none). */
  readonly value = input.required<string>();
  /** The input's `id`, for a `<label for>`. */
  readonly inputId = input<string>();
  /** The input's placeholder; 😀 when none is given. */
  readonly placeholder = input<string>();
  readonly disabled = input(false);
  /** Classes for the input; `qt-input` by default. */
  readonly inputClass = input('qt-input');
  /** The input's `aria-label`. */
  readonly ariaLabel = input<string>();
  /** The input's `aria-describedby`; the cap's message is added to it while shown. */
  readonly ariaDescribedBy = input<string>();

  /** A commit with the new value, `null` for empty. Not emitted when nothing changed. */
  readonly committed = output<string | null>();

  private readonly uid = `qt-emoji-field-${++nextEmojiFieldId}`;
  protected readonly listboxId = `${this.uid}-emoji-listbox`;
  protected readonly errorId = `${this.uid}-emoji-limit`;
  protected readonly emojiMax = GLYPH_EMOJI_MAX;
  protected readonly emptyLabel = PROFILE.ui.emptyLabel;

  protected readonly draft = draftOf(() => this.value());
  private readonly index = signal<CharIndex | null>(PROFILE.loader.getLoaded());
  private readonly trigger = signal<ActiveTrigger | null>(null);
  protected readonly highlight = signal(0);
  protected readonly overLimit = signal(false);
  protected readonly anchor = signal<HTMLDivElement | null>(null);

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly recents = inject(CharRecents);
  /** Where the caret goes once the edited value has been written to the input. */
  private caretAfterRender: number | null = null;
  private destroyed = false;

  protected readonly rows = computed<CharEntry[]>(() => {
    const index = this.index();
    const trigger = this.trigger();
    return index && trigger ? searchChars(index, trigger.query, MENU_LIMIT) : [];
  });
  protected readonly open = computed(() => this.trigger() !== null && this.index() !== null);

  protected readonly menuRows = computed<TypeaheadRow[]>(() =>
    this.rows().map((entry) => ({
      key: entry.char,
      glyph: entry.char,
      label: entry.name,
      detail: entry.aliases[0] ? PROFILE.ui.formatAlias(entry.aliases[0]) : undefined,
    })),
  );
  protected readonly activeId = computed(() =>
    this.open() && this.rows()[this.highlight()] ? typeaheadOptionId(this.listboxId, this.highlight()) : null,
  );
  protected readonly describedBy = computed(
    () => [this.ariaDescribedBy(), this.overLimit() ? this.errorId : null].filter(Boolean).join(' ') || null,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
    });

    // Put the caret where an edit left it, once the value has been written.
    afterRenderEffect(() => {
      this.draft.value();
      const caret = this.caretAfterRender;
      if (caret === null) return;
      this.caretAfterRender = null;
      this.field().nativeElement.setSelectionRange(caret, caret);
    });

    // The menu's anchor: a fixed box over the input, on the window's own
    // container so the menu escapes dialogs and the workspace's stacking
    // contexts.
    effect((onCleanup) => {
      if (!this.open()) return;
      const container = windowContainer();
      if (!container) return;
      const input = this.field().nativeElement;
      const element = document.createElement('div');
      element.className = 'qt-emoji-field-anchor';
      container.appendChild(element);
      const place = () => {
        const rect = input.getBoundingClientRect();
        element.style.left = `${rect.left}px`;
        element.style.top = `${rect.top}px`;
        element.style.width = `${rect.width}px`;
        element.style.height = `${rect.height}px`;
      };
      place();
      // A pick by pointer is handled here, in the capture phase, so the
      // mousedown neither moves focus off the input nor reaches a dialog's
      // outside-click listener.
      const onPointerDown = (event: MouseEvent) => {
        const option = (event.target as Element | null)?.closest?.('[role="option"]');
        event.preventDefault();
        event.stopPropagation();
        if (!option?.id) return;
        const at = Number(option.id.slice(option.id.lastIndexOf('-') + 1));
        if (Number.isInteger(at)) this.pick(at);
      };
      element.addEventListener('mousedown', onPointerDown, true);
      window.addEventListener('scroll', place, true);
      window.addEventListener('resize', place);
      this.anchor.set(element);
      // Runs when the menu closes and when the field is destroyed with it
      // open; the menu is inside the anchor and goes with it.
      onCleanup(() => {
        element.removeEventListener('mousedown', onPointerDown, true);
        window.removeEventListener('scroll', place, true);
        window.removeEventListener('resize', place);
        element.remove();
        this.anchor.set(null);
      });
    });
  }

  /** Replace `[start, end)` of the input's text with an emoji, and remember it. */
  private insertAt(text: string, start: number, end: number, entry: CharEntry): void {
    const next = `${text.slice(0, start)}${entry.char}${text.slice(end)}`;
    this.caretAfterRender = start + entry.char.length;
    this.draft.set(next);
    this.overLimit.set(false);
    this.trigger.set(null);
    this.recents.record(PROFILE, entry.char);
  }

  /**
   * Act on the input as it stands, with the index in hand: open (or move)
   * the menu, commit a closed exact shortcode, or close.
   */
  private evaluateWith(input: HTMLInputElement, loaded: CharIndex): void {
    const before = textBeforeCaret(input);
    const match = before === null ? null : findTrigger(before, PROFILE.trigger);
    if (!match) {
      this.trigger.set(null);
      return;
    }
    if (match.closed) {
      const exact = findByAlias(loaded, match.query, { caseSensitive: PROFILE.caseSensitiveAliases });
      if (exact) this.insertAt(input.value, match.start, match.end + 1, exact);
      else this.trigger.set(null);
      return;
    }
    this.trigger.update((current) =>
      current && current.start === match.start && current.query === match.query
        ? current
        : { start: match.start, end: match.end, query: match.query },
    );
    this.highlight.set(0);
  }

  /**
   * Read the input after an edit. The index is fetched on the first trigger;
   * once it lands the field is read again, so the menu opens or a `:smile:`
   * typed while it loaded commits.
   */
  protected evaluate(input: HTMLInputElement): void {
    const loaded = this.index();
    if (loaded) {
      this.evaluateWith(input, loaded);
      return;
    }
    this.trigger.set(null);
    const before = textBeforeCaret(input);
    if (before === null || !findTrigger(before, PROFILE.trigger)) return;
    void PROFILE.loader.load().then((fresh) => {
      if (!fresh || this.destroyed) return;
      this.index.set(fresh);
      const current = this.field().nativeElement;
      if (document.activeElement === current) this.evaluateWith(current, fresh);
    });
  }

  protected handleInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.draft.set(input.value);
    this.overLimit.set(false);
    if ((event as InputEvent).isComposing) return;
    this.evaluate(input);
  }

  protected pick(rowIndex: number): void {
    const entry = this.rows()[rowIndex];
    const trigger = this.trigger();
    if (!entry || !trigger) return;
    this.insertAt(this.field().nativeElement.value, trigger.start, trigger.end, entry);
  }

  private commit(): void {
    const draft = this.draft.value();
    const next = convertWholeShortcode(this.index(), draft.trim());
    if (next !== draft) this.draft.set(next);
    if (next.length > GLYPH_EMOJI_MAX) {
      this.overLimit.set(true);
      return;
    }
    this.overLimit.set(false);
    if (next !== this.value()) this.committed.emit(next || null);
  }

  protected handleBlur(): void {
    this.trigger.set(null);
    this.commit();
  }

  /** Stop a key the menu handled from reaching the form or a surrounding dialog. */
  private swallow(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
    // Another listener on the input itself must not hear it either.
    event.stopImmediatePropagation();
  }

  protected handleKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (this.open()) {
      const rows = this.rows();
      switch (event.key) {
        case 'ArrowDown':
          this.swallow(event);
          if (rows.length > 0) this.highlight.update((h) => (h + 1) % rows.length);
          return;
        case 'ArrowUp':
          this.swallow(event);
          if (rows.length > 0) this.highlight.update((h) => (h - 1 + rows.length) % rows.length);
          return;
        case 'Enter':
          this.swallow(event);
          if (rows.length > 0) this.pick(this.highlight());
          else this.trigger.set(null);
          return;
        case 'Tab':
          if (rows.length > 0) {
            this.swallow(event);
            this.pick(this.highlight());
          } else {
            this.trigger.set(null);
          }
          return;
        case 'Escape':
          this.swallow(event);
          this.trigger.set(null);
          return;
        default:
          return;
      }
    }
    if (event.key === 'Enter') this.commit();
  }
}
