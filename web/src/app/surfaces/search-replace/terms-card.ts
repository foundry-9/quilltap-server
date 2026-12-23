import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { GLOBAL_REPLACE_MAX_TEXT_LENGTH } from '@/lib/search-replace/types';

import { GlobalSearchReplace } from './global-search-replace';

/** The term, its replacement and how it is matched. The port of `TermsCard`. */
@Component({
  selector: 'qt-search-replace-terms',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section class="qt-card" aria-labelledby="sr-terms-heading">
      <div class="qt-card-header">
        <h2 id="sr-terms-heading" class="qt-card-title">The Terms</h2>
      </div>
      <p class="qt-card-description mb-4">
        Name the phrase to be hunted down and what should stand in its place. Nothing is touched until you say so.
      </p>
      <div class="qt-card-body flex flex-col gap-4">
        <div class="grid gap-4 md:grid-cols-2">
          <div class="flex flex-col gap-1">
            <label for="sr-find" class="qt-label">Find</label>
            <input
              id="sr-find"
              type="text"
              class="qt-input"
              [value]="state.searchText()"
              [attr.maxlength]="maxLength"
              [disabled]="state.running()"
              (input)="state.setSearchText($any($event.target).value)"
              (keydown.enter)="onEnter($event)"
            />
          </div>
          <div class="flex flex-col gap-1">
            <label for="sr-replace" class="qt-label">Replace with</label>
            <input
              id="sr-replace"
              type="text"
              class="qt-input"
              aria-describedby="sr-replace-hint"
              [value]="state.replaceText()"
              [attr.maxlength]="maxLength"
              [disabled]="state.running()"
              (input)="state.setReplaceText($any($event.target).value)"
              (keydown.enter)="onEnter($event)"
            />
            <p id="sr-replace-hint" class="qt-text-xs qt-text-secondary">Leave this empty to delete the term outright.</p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div class="flex items-center gap-2">
            <input
              id="sr-case"
              type="checkbox"
              class="qt-checkbox"
              [checked]="state.caseSensitive()"
              [disabled]="state.running()"
              (change)="state.setCaseSensitive($any($event.target).checked)"
            />
            <label for="sr-case" class="qt-text-small">Match case</label>
          </div>
          <div class="flex items-center gap-2">
            <input
              id="sr-whole"
              type="checkbox"
              class="qt-checkbox"
              [checked]="state.wholeWord()"
              [disabled]="state.running()"
              (change)="state.setWholeWord($any($event.target).checked)"
            />
            <label for="sr-whole" class="qt-text-small">Whole words only</label>
          </div>
          <button type="button" class="qt-button qt-button-primary ml-auto" [disabled]="!state.canSearch()" (click)="state.search()">
            {{ state.searching() ? 'Searching…' : 'Search' }}
          </button>
        </div>
      </div>
    </section>
  `,
})
export class TermsCard {
  protected readonly state = inject(GlobalSearchReplace);
  protected readonly maxLength = GLOBAL_REPLACE_MAX_TEXT_LENGTH;

  protected onEnter(event: Event): void {
    event.preventDefault();
    void this.state.search();
  }
}
