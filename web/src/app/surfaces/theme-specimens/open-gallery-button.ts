import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { paneOfTab } from '@/lib/workspace/workspace-reducer';

import { Icon } from '../../ui/icon';
import { injectWorkspaceTabId } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';

/**
 * Returns a function that opens the specimen gallery: a tab in the pane beside
 * the one the caller's tab is in (the focused pane when the caller is in
 * none), splitting the workspace if need be, so the gallery never covers it.
 * The port of `useOpenSpecimenGallery`
 * (`components/theme-specimens/OpenGalleryButton.tsx`). Call it in an
 * injection context.
 */
export function injectOpenSpecimenGallery(): () => void {
  const workspace = inject(WorkspaceService);
  const tabId = injectWorkspaceTabId();
  return () => {
    const state = workspace.state();
    const here = (tabId ? paneOfTab(state, tabId) : null) ?? state.focusedPane;
    workspace.openTab('theme-specimens', undefined, { pane: here === 'left' ? 'right' : 'left' });
  };
}

/**
 * "Open the gallery": opens Calliope's specimen gallery in the other pane, so
 * it sits beside the editor and repaints as the author works. The port of
 * `OpenGalleryButton` (`components/theme-specimens/OpenGalleryButton.tsx`);
 * the Atelier (L29) draws it.
 */
@Component({
  selector: 'qt-open-gallery-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button type="button" [class]="buttonClass()" (click)="open()">
      <qt-icon name="layers" class="w-4 h-4" />
      <span class="ml-1">Open the gallery</span>
    </button>
  `,
})
export class OpenGalleryButton {
  readonly buttonClass = input('qt-button qt-button-secondary qt-button-sm');

  protected readonly open = injectOpenSpecimenGallery();
}
