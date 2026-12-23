import { ChangeDetectionStrategy, Component } from '@angular/core';

import { filesView } from '@/lib/library/views';

import { SUBSYSTEM_BACKDROP_REPORTER, injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { PageTitle } from '../../ui/page-title';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { LibraryBrowser } from '../library/library-browser';
import { StrayFilesNotice } from './stray-files-notice';

/**
 * The Files tab: Quilltap Uploads, the store where everything filed outside a
 * project lives, in the Library browser. The port of `FilesView`
 * (`app/files/FilesView.tsx`).
 */
@Component({
  selector: 'qt-files-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LibraryBrowser, PageTitle, StrayFilesNotice],
  // The page's picture joins the workspace's one arbitrated backdrop.
  providers: [{ provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false) }],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container qt-text" [style]="background()">
      <div class="flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
        <div>
          <qt-page-title kind="files" headingClass="qt-heading-1 leading-tight" />
          <p class="qt-text-small qt-text-secondary mt-1">Your uploads: files that belong to no project</p>
        </div>
      </div>

      <qt-stray-files-notice />

      <div class="mt-6"><qt-library-browser [view]="view" /></div>

      <div class="mt-8 border qt-border-default rounded-lg p-4 qt-bg-muted/50">
        <h3 class="font-medium mb-2">About Quilltap Uploads</h3>
        <ul class="qt-text-small qt-text-secondary space-y-1 list-disc list-inside">
          <li>These are the files that belong to no project: attachments from project-less chats, pasted pictures, reports, and whatever a restore or an import brought along</li>
          <li>The Quilltap Uploads store also appears in the Scriptorium with the rest of your document stores</li>
          <li>To hand a file to a project, use Move or Copy in its menu and choose the project's store</li>
          <li>Files inside a project are browsed from the project's own page</li>
        </ul>
      </div>
    </div>
  `,
})
export class FilesView {
  protected readonly view = filesView();
  protected readonly background = injectSubsystemBackgroundStyle('commonplace-book');
}
