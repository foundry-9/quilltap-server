import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  ElementRef,
  TemplateRef,
  computed,
  contentChild,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { HelpTopicButton } from './help-topic-button';
import { Icon } from './icon';

/** Marks the card's icon, drawn before the title: `<qt-icon qtCollapsibleCardIcon name="…" />`. */
@Directive({ selector: '[qtCollapsibleCardIcon]' })
export class CollapsibleCardIcon {}

/** Marks a small element shown before the title (the settings page's persona badge). */
@Directive({ selector: '[qtCollapsibleCardBadge]' })
export class CollapsibleCardBadge {}

/**
 * Marks a body that is created only while the card is open:
 * `<ng-template qtCollapsibleCardBody>…</ng-template>`. Plain projected
 * content is created with the card, open or not, so a body that fetches, or
 * is heavy, goes in this template (React mounts a card's children only while
 * it is open).
 */
@Directive({ selector: 'ng-template[qtCollapsibleCardBody]' })
export class CollapsibleCardBody {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}

/** A run of a title or description, marked or plain. */
export interface HighlightRun {
  text: string;
  marked: boolean;
}

function foldChar(ch: string): string {
  return ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * Split `text` into runs, marking every occurrence of any of `terms`. Matching
 * folds case and diacritics per character, so offsets in the folded text line
 * up with the original (a precomposed letter folds to one character).
 */
export function highlightRuns(text: string, terms: readonly string[] | undefined): HighlightRun[] {
  const needles = (terms ?? []).map((t) => t.trim()).filter(Boolean).map((t) => Array.from(t).map(foldChar).join(''));
  if (!text) return [];
  if (needles.length === 0) return [{ text, marked: false }];
  const chars = Array.from(text);
  const folded = chars.map(foldChar);
  const marked = new Array<boolean>(chars.length).fill(false);
  for (let i = 0; i < chars.length; i++) {
    for (const needle of needles) {
      const len = Array.from(needle).length;
      if (folded.slice(i, i + len).join('') === needle) {
        for (let j = i; j < i + len; j++) marked[j] = true;
      }
    }
  }
  const out: HighlightRun[] = [];
  let run = '';
  let runMarked = marked[0] ?? false;
  const flush = () => {
    if (!run) return;
    out.push({ text: run, marked: runMarked });
    run = '';
  };
  chars.forEach((ch, i) => {
    if (marked[i] !== runMarked) {
      flush();
      runMarked = marked[i] ?? false;
    }
    run += ch;
  });
  flush();
  return out;
}

/**
 * A card with a clickable header that toggles visibility of its body: the
 * port of `CollapsibleCard` (`components/ui/CollapsibleCard.tsx`). Uses the
 * `qt-collapsible-card` CSS classes for theming.
 *
 * Supports deep-linking via `sectionId` (sets the element id) and `forceOpen`
 * (opens the card and scrolls it into view once per transition to true; the
 * reader can collapse it afterwards).
 *
 * Two modes. Left alone, the card keeps its own open state, starting from
 * `defaultOpen`. With `open` bound it is controlled: the parent's value is the
 * truth, and the card only asks through `openChange` (so `[(open)]` works, and
 * a parent can drive a single-open accordion).
 *
 * With `helpSlug` a help button sits beside the toggle (never inside it: a
 * button in a button is invalid, and asking for help must not open or close
 * the card) and opens that help page in the Guide.
 *
 * The body is the projected content, or, for a body that should exist only
 * while the card is open, `<ng-template qtCollapsibleCardBody>`. The icon is
 * `[qtCollapsibleCardIcon]` and the badge `[qtCollapsibleCardBadge]`.
 *
 * @example
 * <qt-collapsible-card title="API Keys" description="Keys for your providers" sectionId="api-keys" helpSlug="api-keys-settings">
 *   <qt-icon qtCollapsibleCardIcon name="key" class="w-5 h-5" />
 *   <ng-template qtCollapsibleCardBody><p>The keys, drawn only while the card is open.</p></ng-template>
 * </qt-collapsible-card>
 */
@Component({
  selector: 'qt-collapsible-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HelpTopicButton, Icon, NgTemplateOutlet],
  // `title` is an input here, so a caller's plain attribute must not stay on
  // the host as a native tooltip.
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    <ng-template #header>
      <button
        type="button"
        [class]="helpSlug() ? 'qt-collapsible-card-header flex-1 min-w-0' : 'qt-collapsible-card-header'"
        [attr.aria-expanded]="isOpen()"
        (click)="toggle()"
      >
        <div class="flex items-center gap-3 min-w-0">
          @if (icon()) {
            <span class="qt-collapsible-card-icon"><ng-content select="[qtCollapsibleCardIcon]" /></span>
          }
          <ng-content select="[qtCollapsibleCardBadge]" />
          <div class="min-w-0">
            <!-- Kept on one line: a break between runs would draw a space inside a word. -->
            <h3 class="qt-card-title">@for (run of titleRuns(); track $index) {@if (run.marked) {<mark>{{ run.text }}</mark>} @else {<ng-container>{{ run.text }}</ng-container>}}</h3>
            @if (description()) {
              <p class="qt-card-description">@for (run of descriptionRuns(); track $index) {@if (run.marked) {<mark>{{ run.text }}</mark>} @else {<ng-container>{{ run.text }}</ng-container>}}</p>
            }
          </div>
        </div>
        <qt-icon
          name="chevron-down"
          class="qt-collapsible-card-chevron"
          [class.qt-collapsible-card-chevron-open]="isOpen()"
        />
      </button>
    </ng-template>

    <div
      #card
      [class]="cardClass() ? 'qt-collapsible-card ' + cardClass() : 'qt-collapsible-card'"
      [attr.id]="sectionId() ?? null"
      [attr.data-card]="sectionId() ?? null"
    >
      @if (helpSlug(); as slug) {
        <div class="flex items-center gap-1 pr-2">
          <ng-container [ngTemplateOutlet]="header" />
          <qt-help-topic-button [slug]="slug" [topic]="title()" />
        </div>
      } @else {
        <ng-container [ngTemplateOutlet]="header" />
      }
      @if (isOpen()) {
        <div class="qt-collapsible-card-divider"></div>
        <div class="qt-collapsible-card-body">
          @if (lazyBody(); as body) {
            <ng-container [ngTemplateOutlet]="body.template" />
          }
          <ng-content />
        </div>
      }
    </div>
  `,
})
export class CollapsibleCard {
  readonly title = input.required<string>();
  readonly description = input<string>();
  /** The uncontrolled card's first state. */
  readonly defaultOpen = input(false);
  /** Stable, URL-friendly identifier: the card element's `id` and `data-card`. */
  readonly sectionId = input<string>();
  /** When it becomes true, opens the card and scrolls it into view (one-shot per transition; the reader can still collapse it). */
  readonly forceOpen = input(false);
  /**
   * Controlled-mode open state. When bound to a boolean, the card uses it as
   * the source of truth and ignores its own. Pair with `openChange` so the
   * parent can drive single-open accordion behaviour.
   */
  readonly open = input<boolean>();
  /** Terms to mark (`<mark>`) in the title and description, case- and accent-insensitively. */
  readonly highlight = input<readonly string[]>();
  /** Extra classes for the card's outer element (e.g. a grid span such as `col-span-full`). */
  readonly cardClass = input('');
  /** Help page for this card (a file name in `help/` without `.md`); draws a help button beside the toggle. */
  readonly helpSlug = input<string>();

  /** Controlled mode: the next desired open state. */
  readonly openChange = output<boolean>();

  protected readonly icon = contentChild(CollapsibleCardIcon);
  protected readonly lazyBody = contentChild(CollapsibleCardBody);
  private readonly card = viewChild<ElementRef<HTMLElement>>('card');

  /** The reader's own choice, once made (or once forced); null until then. */
  private readonly chosen = signal<boolean | null>(null);
  /** The uncontrolled card's first state, read once when first asked for. */
  private initial: boolean | null = null;

  protected readonly isOpen = computed(() => {
    const controlled = this.open();
    if (controlled !== undefined) return controlled;
    const chosen = this.chosen();
    if (chosen !== null) return chosen;
    this.initial ??= untracked(() => this.defaultOpen() || this.forceOpen());
    return this.initial;
  });

  protected readonly titleRuns = computed(() => highlightRuns(this.title(), this.highlight()));
  protected readonly descriptionRuns = computed(() => highlightRuns(this.description() ?? '', this.highlight()));

  constructor() {
    // When forceOpen activates, open the card and scroll to it, once per
    // false-to-true transition. In controlled mode the parent owns the open
    // state, so the card only asks through openChange. The one-shot latch
    // matters there: a parent that keeps forceOpen true (a `?section=` deep
    // link stays focused until the reader picks another group) would otherwise
    // re-open the card every time the reader collapsed it (#462).
    let handled = false;
    effect(() => {
      if (!this.forceOpen()) {
        handled = false;
        return;
      }
      if (handled) return;
      handled = true;
      untracked(() => {
        const controlled = this.open();
        if (controlled !== undefined) {
          if (!controlled) this.openChange.emit(true);
        } else {
          this.chosen.set(true);
        }
      });
      requestAnimationFrame(() => {
        this.card()?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  protected toggle(): void {
    const controlled = this.open();
    if (controlled !== undefined) {
      this.openChange.emit(!controlled);
    } else {
      this.chosen.set(!this.isOpen());
    }
  }
}
