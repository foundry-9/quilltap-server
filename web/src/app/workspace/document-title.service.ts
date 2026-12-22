import { DestroyRef, Injectable, effect, inject } from '@angular/core';

import { browserTitle } from '@/lib/workspace/tab-meta';
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer';

import { WorkspaceService } from './workspace.service';

/**
 * The browser's title follows the tab in front: the one writer of
 * `document.title` in the app (a gate holds it). The port of
 * `WorkspaceDocumentTitle` (`components/workspace/WorkspaceDocumentTitle.tsx`).
 *
 * Every workspace tab stays alive (a tab not in front is only `display:
 * none`), so a view must never set the title itself: a hidden chat would keep
 * it. This service writes `browserTitle(focusedActiveTab(state))` whenever
 * that tab or its title changes, and puts back the title it found when the
 * workspace goes.
 *
 * It is provided by `qt-workspace-host`, so it lives exactly as long as the
 * workspace is on screen. React also watches `<head>` because Next rewrites
 * the title on every navigation; nothing else writes it here, so there is no
 * watcher.
 */
@Injectable()
export class DocumentTitleService {
  constructor() {
    const workspace = inject(WorkspaceService);
    const found = document.title;
    effect(() => {
      document.title = browserTitle(focusedActiveTab(workspace.state()));
    });
    inject(DestroyRef).onDestroy(() => {
      document.title = found;
    });
  }
}
