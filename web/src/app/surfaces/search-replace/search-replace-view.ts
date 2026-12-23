import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { SUBSYSTEM_BACKDROP_REPORTER, injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { PageTitle } from '../../ui/page-title';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { ActionBar } from './action-bar';
import { ClassesCard } from './classes-card';
import { GlobalSearchReplace } from './global-search-replace';
import { ProgressPanel } from './progress-panel';
import { ResultsPanel } from './results-panel';
import { TermsCard } from './terms-card';

/**
 * The Search & Replace tab, the Library's global find-and-replace: name a term
 * and its replacement, take a census of every class of record that holds it,
 * choose the classes, and run the replacement. One scrolling page, not a
 * wizard. The port of `app/search-replace/SearchReplaceView.tsx`.
 */
@Component({
  selector: 'qt-search-replace-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActionBar, ClassesCard, PageTitle, ProgressPanel, ResultsPanel, TermsCard],
  providers: [
    GlobalSearchReplace,
    { provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false) },
  ],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container qt-text" [style]="background()">
      <div class="border-b qt-border-default/60 pb-6">
        <qt-page-title kind="search-replace" headingClass="qt-heading-1 leading-tight" />
        <p class="qt-text-small qt-text-secondary mt-1">
          One term, one substitute, and the whole household set right in a single sweep
        </p>
      </div>

      <div class="mt-6 flex flex-col gap-6">
        <qt-search-replace-terms />
        <qt-search-replace-classes />
        <qt-search-replace-action-bar />
        @if (state.running()) {
          <qt-search-replace-progress
            [progress]="state.progress()"
            [stopping]="state.stopping()"
            [reattached]="state.reattached()"
            (stopped)="state.stop()"
          />
        }
        @if (state.runError(); as message) {
          <div class="qt-alert qt-alert-error" role="alert">{{ message }}</div>
        }
        @if (state.result(); as result) {
          <qt-search-replace-results [result]="result" (startedAgain)="state.startAgain()" />
        }
      </div>
    </div>
  `,
})
export class SearchReplaceView {
  protected readonly state = inject(GlobalSearchReplace);
  protected readonly background = injectSubsystemBackgroundStyle('commonplace-book');
}
