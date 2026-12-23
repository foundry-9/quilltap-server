import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { Icon } from '../../ui/icon';
import { NotPortedNotice } from '../../workspace/doors';

/**
 * The home page's quick actions: Start a Chat, Start Autonomous Room, New
 * Project, Generate Image. The port of `QuickActionsRow`
 * (`components/homepage/QuickActionsRow.tsx`). Picking up the last
 * conversation is the resume card's work, which honours quick-hide.
 *
 * The links are the workspace's: its link interceptor opens the New Chat
 * dialog (`NewChatDoor`) or the tab. New Project opens Prospero's dialog
 * (`components/projects/CreateProjectDialog.tsx`, lane L17), which is not
 * ported yet, so until it is the button says so.
 */
@Component({
  selector: 'qt-home-quick-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-quick-actions">
      <a href="/salon/new" class="qt-button qt-button-primary gap-2">
        <qt-icon name="chat" class="w-4 h-4" />
        <span class="hidden sm:inline">Start a Chat</span>
        <span class="sm:hidden">Chat</span>
      </a>

      <a
        href="/salon/new?autonomous=1"
        class="qt-button qt-button-secondary gap-2"
        title="Create a character-to-character room that runs on a schedule or on demand"
      >
        <qt-icon name="clock" class="w-4 h-4" />
        <span class="hidden sm:inline">Start Autonomous Room</span>
        <span class="sm:hidden">Auto Room</span>
      </a>

      <button type="button" (click)="newProject()" class="qt-button qt-button-secondary gap-2">
        <qt-icon name="folder-plus" class="w-4 h-4" />
        <span class="hidden sm:inline">New Project</span>
        <span class="sm:hidden">Project</span>
      </button>

      <a href="/generate-image" class="qt-button qt-button-secondary gap-2">
        <qt-icon name="image" class="w-4 h-4" />
        <span class="hidden sm:inline">Generate Image</span>
        <span class="sm:hidden">Image</span>
      </a>
    </div>
  `,
})
export class QuickActionsRow {
  private readonly notPorted = inject(NotPortedNotice);

  /** L17's slot: its Create Project dialog opens here, over `injectCreateProject`. */
  protected newProject(): void {
    this.notPorted.say('The New Project dialog');
  }
}
