import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { escapeRegExp } from '@/lib/chat/conversation-search';

/** One run of a highlighted text: marked when it is the query. */
export interface HighlightPart {
  text: string;
  match: boolean;
}

/**
 * Split `text` on the query, whatever its case, keeping the matches. An empty
 * query or text is one unmarked part.
 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  if (!query || !text) return [{ text, match: false }];
  const parts = text.split(new RegExp(`(${escapeRegExp(query)})`, 'gi'));
  return parts.map((part) => ({ text: part, match: part.toLowerCase() === query.toLowerCase() }));
}

/**
 * A text with every occurrence of the query marked (`qt-highlight`): the port
 * of `HighlightedText` (`components/search/search-results.tsx`). The host
 * draws no box of its own, so the text flows in the paragraph that holds it.
 */
@Component({
  selector: 'qt-highlighted-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  // One line, no spaces between the pieces: a space here would be drawn
  // between a match and the text beside it.
  template: `@for (part of parts(); track $index) {@if (part.match) {<mark class="qt-highlight">{{ part.text }}</mark>} @else {<ng-container>{{ part.text }}</ng-container>}}`,
})
export class HighlightedText {
  readonly text = input.required<string>();
  readonly query = input.required<string>();

  protected readonly parts = computed(() => highlightParts(this.text(), this.query()));
}
