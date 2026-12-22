import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ConversationMatch } from '@/lib/chat/conversation-search';

import { HighlightedText } from './highlighted-text';
import { searchOptionId } from './result-navigation';

/** When a match was said: a short date and time, or nothing for a date that cannot be read. */
export function formatWhen(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * The "This conversation" group of the search bar: matches inside the open
 * Salon chat, newest first. The port of `ConversationMatches`
 * (`components/search/conversation-matches.tsx`). Picking one scrolls the
 * transcript to it; it does not navigate, so these are not links. Each is an
 * option of the search box's listbox, reached with the arrow keys like any
 * other result.
 */
@Component({
  selector: 'qt-conversation-matches',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HighlightedText],
  host: { class: 'contents' },
  template: `
    <div class="py-2" role="group" aria-label="Matches in this conversation">
      <div class="px-3 py-1 qt-text-xs font-semibold uppercase tracking-wider">
        <span aria-hidden="true">🔖</span> This conversation ({{ count() }})
      </div>
      @if (matches().length === 0) {
        <p class="px-3 py-2 qt-text-small">Not a whisper of "{{ query() }}" in this conversation</p>
      } @else {
        <div class="space-y-1">
          @for (match of matches(); track match.messageId) {
            <!-- A div, not a button: the row is prose, and two bundled themes
                 set every button in tracked capitals. -->
            <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events -- an option of the search box's listbox: the box holds focus and opens the active row by clicking it -->
            <div
              [id]="optionId(match.messageId)"
              role="option"
              [attr.aria-selected]="optionId(match.messageId) === activeOptionId()"
              [attr.data-keyboard-active]="optionId(match.messageId) === activeOptionId() ? 'true' : null"
              tabindex="-1"
              (click)="selected.emit(match.messageId)"
              class="block w-full text-left p-3 qt-hover-accent rounded-lg transition-colors cursor-pointer"
            >
              <div class="flex items-center gap-2 flex-wrap">
                <span class="qt-text-primary truncate">{{ match.speaker ?? 'Unknown speaker' }}</span>
                @if (match.isAnnouncement) {
                  <span class="text-xs px-1.5 py-0.5 rounded qt-badge-info">Announcement</span>
                }
                @if (match.occurrences > 1) {
                  <span class="qt-text-xs">×{{ match.occurrences }}</span>
                }
                <span class="qt-text-xs ml-auto">{{ when(match.createdAt) }}</span>
              </div>
              <p class="qt-text-small mt-1 line-clamp-2">
                <qt-highlighted-text [text]="match.snippet" [query]="trimmedQuery()" />
              </p>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class ConversationMatches {
  readonly matches = input.required<ConversationMatch[]>();
  /** Every matching message, including those past the shown list. */
  readonly total = input.required<number>();
  readonly query = input.required<string>();
  /** The listbox these rows belong to; option ids are built from it. */
  readonly listboxId = input.required<string>();
  /** The option the keyboard has made active, or null. */
  readonly activeOptionId = input<string | null>(null);

  /** A match was picked: its message id. */
  readonly selected = output<string>();

  protected readonly trimmedQuery = computed(() => this.query().trim());
  /** The shown matches against the whole count, or the count alone when all are shown. */
  protected readonly count = computed(() =>
    this.matches().length < this.total() ? `${this.matches().length}/${this.total()}` : `${this.total()}`,
  );

  protected optionId(messageId: string): string {
    return searchOptionId(this.listboxId(), 'conversation', messageId);
  }

  protected when(createdAt: string): string {
    return formatWhen(createdAt);
  }
}
