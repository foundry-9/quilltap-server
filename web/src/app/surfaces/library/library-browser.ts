import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, input, output, signal } from '@angular/core';

import type { LibraryEntry } from '@/lib/library/source';
import type { LibraryView } from '@/lib/library/views';
import { storeNotice } from '@/lib/library/wording';

import { LibraryListing, LibraryListingContext, type FooterActions } from './library-listing';
import { injectLibrarySource, type LibrarySourceState } from './library-source';

export type { FooterActions } from './library-listing';

/** How long a typed search waits before the roll-up asks the server. */
const SEARCH_DEBOUNCE_MS = 350;

/**
 * The Library browser: every screen that browses stored files is this
 * component handed a view (`lib/library/views.ts`): Files, a project's store,
 * the Scriptorium's store page, My Photos, a character's Photo Album and
 * Avatar Rolls, and the pickers. The port of `LibraryBrowser`
 * (`components/library/LibraryBrowser.tsx`).
 *
 * The view says where the files come from, the layout before the person picks
 * one and the key that choice is remembered under, whether it shows pictures
 * only, and which actions it offers; each file's own store narrows those
 * further. A file opens read-only in the document viewer, or, in a picture
 * view, in the picture viewer. With `picking`, opening one emits `picked`
 * instead, and the ⋮ menus stay.
 *
 * @example
 * <qt-library-browser [view]="view" />
 * <qt-library-browser [view]="view()" canOpenStores (storeOpened)="open($event)" />
 * <qt-library-browser [view]="view()" picking scrollList (picked)="choose($event)" [footerActions]="newHere" />
 * <ng-template #newHere let-folder><button type="button" (click)="create(folder)">New document here</button></ng-template>
 */
@Component({
  selector: 'qt-library-browser',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LibraryListing],
  providers: [{ provide: LibraryListingContext, useExisting: LibraryBrowser }],
  host: { class: 'contents' },
  template: `
    @if (notice(); as words) {
      <p class="qt-text-small qt-text-muted p-4">{{ words }}</p>
    } @else {
      @for (key of keys(); track key) {
        <qt-library-listing
          [canOpenStores]="canOpenStores()"
          [scrollList]="scrollList()"
          [picking]="picking()"
          [footerActions]="footerActions()"
          (storeOpened)="storeOpened.emit($event)"
          (picked)="picked.emit($event)"
          (avatarChanged)="avatarChanged.emit()"
        />
      }
    }
  `,
})
export class LibraryBrowser implements LibraryListingContext {
  readonly view = input.required<LibraryView>();
  /** Whether a "where else" location in another store can be opened (`storeOpened`); otherwise it is named only. */
  readonly canOpenStores = input(false, { transform: booleanAttribute });
  /** Cap the list's height (a dialog) instead of letting it grow with the page. */
  readonly scrollList = input(false, { transform: booleanAttribute });
  /** Pick mode: opening a file emits `picked` instead of showing it. */
  readonly picking = input(false, { transform: booleanAttribute });
  /** More footer buttons: a template given the folder being browsed. */
  readonly footerActions = input<FooterActions>();

  /** Open this store. */
  readonly storeOpened = output<string>();
  /** A file was opened in pick mode. */
  readonly picked = output<LibraryEntry>();
  /** A picture here became the character's avatar. */
  readonly avatarChanged = output<void>();

  readonly query = signal('');
  private readonly serverQuery = signal('');
  readonly source: LibrarySourceState = injectLibrarySource(this.view, { search: this.serverQuery });
  protected readonly notice = computed(() =>
    storeNotice(this.view(), {
      storeId: this.source.storeId(),
      resolving: this.source.resolving(),
      unreachable: this.source.unreachable(),
    }),
  );
  /** One listing per store: another store starts afresh. */
  protected readonly keys = computed(() => [this.source.storeId() ?? this.view().id]);

  constructor() {
    effect((onCleanup) => {
      const query = this.query().trim();
      const timer = setTimeout(() => this.serverQuery.set(query), SEARCH_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }
}
