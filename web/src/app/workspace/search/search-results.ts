import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import type {
  DocumentSearchResultItem,
  SearchGroup,
  SearchResult,
  SearchType,
} from '@/lib/schemas/search.types';

import { matchCount } from '@/lib/ui/search';

import { HighlightedText } from './highlighted-text';
import { injectOpenDocumentFromSearch } from './open-document-from-search';
import { searchOptionId } from './result-navigation';
import { TYPE_ICONS, TYPE_LABELS, TYPE_LABELS_PLURAL } from './types';

/**
 * The results of a search, one group per type in the order the route sent them.
 *
 * Every row is an option of the search box's listbox (`listboxId`), with a
 * stable id the keyboard can make active; the box opens a row by clicking it. A
 * row is a link to the result's own address, and needs no handler to open it:
 * the workspace's link interceptor opens that address as a tab in place, and a
 * modified click is the browser's.
 *
 * A document is the exception. Its href is the *standalone* deep link, so a
 * middle-click or a copied link opens it with no chat attached, and a plain
 * click is answered here (`injectOpenDocumentFromSearch`), which upgrades to
 * an in-chat open when a Salon is in front. The anchor is marked
 * `data-workspace-in-place` (`WORKSPACE_IN_PLACE_ATTR`) so the interceptor,
 * which would otherwise hand the standalone address to the router, leaves the
 * click to that handler.
 *
 * A `capped` group matched more than the search read: its count is "N+", and
 * its row "Show the first N".
 *
 * A group's "Show all N" row is drawn only when `showAllOffered` (the dialog's
 * one-type view pages instead).
 */
@Component({
  selector: 'qt-search-results',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HighlightedText],
  host: { class: 'contents' },
  template: `
    @if (isLoading()) {
      <div class="p-6 text-center">
        <div class="inline-block animate-spin rounded-full h-8 w-8 qt-spinner"></div>
        <p class="mt-2 qt-text-small">Searching...</p>
      </div>
    } @else if (groups().length === 0) {
      <div class="p-6 text-center">
        <p class="qt-text-small">No results found for "{{ query() }}"</p>
        <p class="qt-text-xs mt-1">Try searching for characters, chats, messages, documents, tags, or memories</p>
      </div>
    } @else {
      <div class="divide-y qt-divide-default">
        @for (group of groups(); track group.type) {
          <div class="py-2" role="group" [attr.aria-labelledby]="optionId('heading', group.type)">
            <div
              [id]="optionId('heading', group.type)"
              class="px-3 py-1 qt-text-xs font-semibold uppercase tracking-wider flex items-center gap-1"
            >
              <span>{{ icons[group.type] }} {{ pluralLabels[group.type] }}</span>
              <span>({{ matchCount(group) }})</span>
            </div>
            <div class="space-y-1">
              <!-- Composite key, so a row is unique across types. -->
              @for (result of group.results; track result.type + '-' + result.id) {
                @switch (result.type) {
                  @case ('characters') {
                    <a
                      [id]="optionId(result.type, result.id)"
                      role="option"
                      [attr.aria-selected]="isActive(result.type, result.id)"
                      [attr.data-keyboard-active]="isActive(result.type, result.id) ? 'true' : null"
                      tabindex="-1"
                      [href]="result.url"
                      (click)="resultClicked.emit()"
                      class="block p-3 qt-hover-accent rounded-lg transition-colors"
                    >
                      <div class="flex items-start gap-3">
                        @if (result.avatarUrl) {
                          <img
                            [src]="result.avatarUrl"
                            [alt]="result.name"
                            class="w-10 h-10 rounded-full object-cover flex-shrink-0"
                          />
                        } @else {
                          <div class="w-10 h-10 rounded-full qt-bg-primary/10 flex items-center justify-center flex-shrink-0">
                            <span class="text-lg">{{ icons.characters }}</span>
                          </div>
                        }
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2">
                            <span class="qt-text-primary truncate">{{ result.name }}</span>
                            @if (result.isFavorite) {
                              <span class="qt-text-warning">★</span>
                            }
                            <span class="text-xs px-1.5 py-0.5 rounded qt-badge-character">{{ labels.characters }}</span>
                          </div>
                          @if (result.title) {
                            <p class="qt-text-xs truncate">{{ result.title }}</p>
                          }
                          <p class="qt-text-small mt-1 line-clamp-2">
                            @if (result.matchedTag; as tag) {
                              <span>
                                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs mr-1 qt-badge-tag">🏷️ {{ tag.name }}</span>{{ snippetWithoutTag(result.snippet, tag.name) }}
                              </span>
                            } @else {
                              <qt-highlighted-text [text]="result.snippet" [query]="query()" />
                            }
                          </p>
                        </div>
                      </div>
                    </a>
                  }
                  @case ('chats') {
                    <a
                      [id]="optionId(result.type, result.id)"
                      role="option"
                      [attr.aria-selected]="isActive(result.type, result.id)"
                      [attr.data-keyboard-active]="isActive(result.type, result.id) ? 'true' : null"
                      tabindex="-1"
                      [href]="result.url"
                      (click)="resultClicked.emit()"
                      class="block p-3 qt-hover-accent rounded-lg transition-colors"
                    >
                      <div class="flex items-start gap-3">
                        <div class="w-10 h-10 rounded-full qt-bg-info/10 flex items-center justify-center flex-shrink-0">
                          <span class="text-lg">{{ icons.chats }}</span>
                        </div>
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2 flex-wrap">
                            <span class="qt-text-primary truncate">{{ result.name }}</span>
                            <span class="text-xs px-1.5 py-0.5 rounded qt-badge-chat">{{ labels.chats }}</span>
                            <!-- A chat found through a character in it. -->
                            @if (result.matchedViaCharacter) {
                              <span class="text-xs px-1.5 py-0.5 rounded qt-badge-related">Related</span>
                            }
                          </div>
                          <div class="flex items-center gap-2 qt-text-xs">
                            @if (result.characterNames && result.characterNames.length > 0) {
                              <span>with {{ result.characterNames.join(', ') }}</span>
                            }
                            @if (result.messageCount !== undefined) {
                              <span>• {{ result.messageCount }} messages</span>
                            }
                          </div>
                          <p class="qt-text-small mt-1 line-clamp-2">
                            @if (result.matchedTag; as tag) {
                              <span>
                                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs mr-1 qt-badge-tag">🏷️ {{ tag.name }}</span>{{ snippetWithoutTag(result.snippet, tag.name) }}
                              </span>
                            } @else if (result.matchedViaCharacter; as character) {
                              <span>
                                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs mr-1 qt-badge-character">🎭 {{ character.name }}</span>
                                Chat includes matching character
                              </span>
                            } @else {
                              <qt-highlighted-text [text]="result.snippet" [query]="query()" />
                            }
                          </p>
                        </div>
                      </div>
                    </a>
                  }
                  @case ('tags') {
                    <a
                      [id]="optionId(result.type, result.id)"
                      role="option"
                      [attr.aria-selected]="isActive(result.type, result.id)"
                      [attr.data-keyboard-active]="isActive(result.type, result.id) ? 'true' : null"
                      tabindex="-1"
                      [href]="result.url"
                      (click)="resultClicked.emit()"
                      class="block p-3 qt-hover-accent rounded-lg transition-colors"
                    >
                      <div class="flex items-start gap-3">
                        <div class="w-10 h-10 rounded-full qt-bg-warning/10 flex items-center justify-center flex-shrink-0">
                          <span class="text-lg">{{ icons.tags }}</span>
                        </div>
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2">
                            <span class="qt-text-primary">
                              <qt-highlighted-text [text]="result.name" [query]="query()" />
                            </span>
                            <span class="text-xs px-1.5 py-0.5 rounded qt-badge-tag">{{ labels.tags }}</span>
                            @if (result.quickHide) {
                              <span class="qt-text-xs px-1.5 py-0.5 qt-bg-muted rounded">Quick Hide</span>
                            }
                          </div>
                          <p class="qt-text-small mt-1">Used {{ result.usageCount }} time{{ result.usageCount !== 1 ? 's' : '' }} across characters and chats</p>
                        </div>
                      </div>
                    </a>
                  }
                  @case ('memories') {
                    <a
                      [id]="optionId(result.type, result.id)"
                      role="option"
                      [attr.aria-selected]="isActive(result.type, result.id)"
                      [attr.data-keyboard-active]="isActive(result.type, result.id) ? 'true' : null"
                      tabindex="-1"
                      [href]="result.url"
                      (click)="resultClicked.emit()"
                      class="block p-3 qt-hover-accent rounded-lg transition-colors"
                    >
                      <div class="flex items-start gap-3">
                        <div class="w-10 h-10 rounded-full qt-bg-destructive/10 flex items-center justify-center flex-shrink-0">
                          <span class="text-lg">{{ icons.memories }}</span>
                        </div>
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2">
                            <span class="qt-text-primary truncate">{{ result.name }}</span>
                            <span class="text-xs px-1.5 py-0.5 rounded qt-badge-memory">{{ labels.memories }}</span>
                            <span
                              class="text-xs px-1.5 py-0.5 rounded"
                              [class.qt-badge-manual]="result.source === 'MANUAL'"
                              [class.qt-badge-auto]="result.source !== 'MANUAL'"
                              >{{ result.source === 'MANUAL' ? 'Manual' : 'Auto' }}</span
                            >
                          </div>
                          @if (result.characterName) {
                            <p class="qt-text-xs">Memory for {{ result.characterName }}</p>
                          }
                          <p class="qt-text-small mt-1 line-clamp-2">
                            @if (result.matchedTag; as tag) {
                              <span>
                                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs mr-1 qt-badge-tag">🏷️ {{ tag.name }}</span>{{ snippetWithoutTag(result.snippet, tag.name) }}
                              </span>
                            } @else {
                              <qt-highlighted-text [text]="result.snippet" [query]="query()" />
                            }
                          </p>
                          <div class="flex items-center gap-2 mt-1">
                            <div class="flex items-center gap-1">
                              <span class="qt-text-xs">Importance:</span>
                              <div class="qt-progress qt-progress-sm w-16">
                                <div
                                  class="qt-progress-fill qt-progress-fill-danger"
                                  [style.width.%]="result.importance * 100"
                                ></div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </a>
                  }
                  @case ('messages') {
                    <a
                      [id]="optionId(result.type, result.id)"
                      role="option"
                      [attr.aria-selected]="isActive(result.type, result.id)"
                      [attr.data-keyboard-active]="isActive(result.type, result.id) ? 'true' : null"
                      tabindex="-1"
                      [href]="result.url"
                      (click)="resultClicked.emit()"
                      class="block p-3 qt-hover-accent rounded-lg transition-colors"
                    >
                      <div class="flex items-start gap-3">
                        <div class="w-10 h-10 rounded-full qt-bg-warning/10 flex items-center justify-center flex-shrink-0">
                          <span class="text-lg">{{ icons.messages }}</span>
                        </div>
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2 flex-wrap">
                            <span class="qt-text-primary truncate">{{ result.chatTitle }}</span>
                            <span class="text-xs px-1.5 py-0.5 rounded qt-badge-message">{{ labels.messages }}</span>
                            <span
                              class="text-xs px-1.5 py-0.5 rounded"
                              [class.qt-badge-info]="result.role === 'USER'"
                              [class.qt-badge-character]="result.role !== 'USER'"
                              >{{ result.role === 'USER' ? 'You' : 'Character' }}</span
                            >
                          </div>
                          @if (result.characterNames && result.characterNames.length > 0) {
                            <p class="qt-text-xs">with {{ result.characterNames.join(', ') }}</p>
                          }
                          <p class="qt-text-small mt-1 line-clamp-2">
                            <qt-highlighted-text [text]="result.snippet" [query]="query()" />
                          </p>
                        </div>
                      </div>
                    </a>
                  }
                  @case ('documents') {
                    <a
                      [id]="optionId(result.type, result.id)"
                      role="option"
                      [attr.aria-selected]="isActive(result.type, result.id)"
                      [attr.data-keyboard-active]="isActive(result.type, result.id) ? 'true' : null"
                      tabindex="-1"
                      [href]="result.url"
                      data-workspace-in-place=""
                      (click)="openDocumentResult($event, result)"
                      class="block p-3 qt-hover-accent rounded-lg transition-colors"
                    >
                      <div class="flex items-start gap-3">
                        <div class="w-10 h-10 rounded-full qt-bg-primary/10 flex items-center justify-center flex-shrink-0">
                          <span class="text-lg">{{ icons.documents }}</span>
                        </div>
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2 flex-wrap">
                            <span class="qt-text-primary truncate">
                              <qt-highlighted-text [text]="result.name" [query]="query()" />
                            </span>
                            <span class="text-xs px-1.5 py-0.5 rounded qt-badge-info">{{ labels.documents }}</span>
                            @if (result.storeType === 'character') {
                              <span class="text-xs px-1.5 py-0.5 rounded qt-badge-character">Vault</span>
                            }
                          </div>
                          <p class="qt-text-xs truncate">{{ result.mountPointName }} · {{ result.relativePath }}</p>
                          <p class="qt-text-small mt-1 line-clamp-2">
                            <qt-highlighted-text [text]="result.snippet" [query]="query()" />
                          </p>
                        </div>
                      </div>
                    </a>
                  }
                }
              }
              @if (showAllOffered() && group.total > group.results.length) {
                <!-- A div, not a button: two bundled themes set every button
                     in tracked capitals. Reached by the arrow keys as an option. -->
                <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events -- an option of the search box's listbox: the box holds focus and opens the active row by clicking it -->
                <div
                  [id]="optionId('show-all', group.type)"
                  role="option"
                  [attr.aria-selected]="isActive('show-all', group.type)"
                  [attr.data-keyboard-active]="isActive('show-all', group.type) ? 'true' : null"
                  tabindex="-1"
                  (click)="showAll.emit(group.type)"
                  class="block px-3 py-2 qt-text-small qt-text-brand qt-hover-accent rounded-lg transition-colors cursor-pointer"
                >
                  Show {{ group.capped ? 'the first' : 'all' }} {{ group.total }} {{ pluralLabels[group.type].toLowerCase() }} →
                </div>
              }
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class SearchResults {
  /** One group per type, in the order the route returned them. */
  readonly groups = input.required<SearchGroup[]>();
  readonly query = input.required<string>();
  readonly isLoading = input(false);
  /** The listbox these rows belong to; option ids are built from it. */
  readonly listboxId = input.required<string>();
  /** The option the keyboard has made active, or null. */
  readonly activeOptionId = input<string | null>(null);
  /** Whether a group with more results than it shows draws a "Show all N" row. */
  readonly showAllOffered = input(false);

  /** A result was opened. */
  readonly resultClicked = output<void>();
  /** A group's "Show all N" row was chosen. */
  readonly showAll = output<SearchType>();

  protected readonly icons = TYPE_ICONS;
  protected readonly labels = TYPE_LABELS;
  protected readonly pluralLabels = TYPE_LABELS_PLURAL;
  protected readonly matchCount = matchCount;

  private readonly openDocument = injectOpenDocumentFromSearch();

  protected optionId(kind: string, id: string): string {
    return searchOptionId(this.listboxId(), kind, id);
  }

  protected isActive(kind: string, id: string): boolean {
    return this.optionId(kind, id) === this.activeOptionId();
  }

  /** A tag-matched result's snippet, without the "Tagged with" lead the tag badge replaces. */
  protected snippetWithoutTag(snippet: string, tagName: string): string {
    return snippet.replace(`Tagged with "${tagName}"`, '').replace(/^[:\s-]+/, '');
  }

  /** A click on a document: the open is the document door's; a click it left to the browser closes nothing. */
  protected openDocumentResult(event: MouseEvent, result: SearchResult): void {
    this.openDocument(result as DocumentSearchResultItem, event);
    if (!event.defaultPrevented) return;
    this.resultClicked.emit();
  }
}
