import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { REPLACE_TARGETS, REPLACE_TARGET_GROUPS } from '@/lib/search-replace/targets';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';

import { GlobalSearchReplace } from './global-search-replace';
import { TargetRow } from './target-row';

const GROUPS = REPLACE_TARGET_GROUPS.map((group) => ({
  ...group,
  targets: REPLACE_TARGETS.filter((target) => target.group === group.id),
}));

/** The classes of record a replace may rewrite, and what the search found in each. The port of `ClassesCard`. */
@Component({
  selector: 'qt-search-replace-classes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TargetRow],
  host: { class: 'block' },
  template: `
    <section class="qt-card" aria-labelledby="sr-classes-heading">
      <div class="qt-card-header flex-wrap gap-2">
        <h2 id="sr-classes-heading" class="qt-card-title">The Shelves</h2>
        <div class="flex gap-2">
          <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="state.running()" (click)="state.selectAll()">Select all</button>
          <button type="button" class="qt-button qt-button-secondary qt-button-sm" [disabled]="state.running()" (click)="state.selectNone()">Select none</button>
        </div>
      </div>
      <p class="qt-card-description mb-4">
        Choose which kinds of record may be rewritten. Switching a shelf on or off needs no fresh search.
      </p>
      <div class="qt-card-body flex flex-col gap-4">
        @if (state.searchError(); as message) {
          <div class="qt-alert qt-alert-error" role="alert">{{ message }}</div>
        }
        @for (group of groups; track group.id) {
          <fieldset class="border-0 p-0 m-0 min-w-0">
            <legend class="qt-text-label mb-1">{{ group.label }}</legend>
            <ul>
              @for (target of group.targets; track target.id) {
                <li class="py-3 border-b qt-border-default/60 last:border-b-0">
                  <qt-search-replace-target
                    [target]="target"
                    [checked]="state.checked().has(target.id)"
                    [disabled]="state.running()"
                    [replaceText]="state.replaceText()"
                    [rewrite]="rewrite()"
                    [found]="state.previewById().get(target.id)"
                    (toggled)="state.toggleTarget(target.id, $event)"
                  />
                </li>
              }
            </ul>
          </fieldset>
        }
      </div>
    </section>
  `,
})
export class ClassesCard {
  protected readonly state = inject(GlobalSearchReplace);
  protected readonly groups = GROUPS;

  /**
   * The same matcher the server replaces with. A preview is only ever shown
   * for the inputs as they stand, so this describes the samples on screen.
   */
  protected readonly rewrite = computed(() => {
    const matcher = createTextMatcher(this.state.searchText(), this.state.replaceText(), {
      caseSensitive: this.state.caseSensitive(),
      wholeWord: this.state.wholeWord(),
    });
    return (text: string) => matcher.replace(text).text;
  });
}
