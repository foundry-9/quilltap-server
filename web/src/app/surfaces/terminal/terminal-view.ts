import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import type { TerminalTabPayload } from '@/lib/workspace/types';

import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { TabPortalHost } from './tab-portal-host';

/**
 * The terminal workspace tab: the port of `TerminalView`
 * (`components/workspace/TerminalDocumentViews.tsx`). It belongs to a chat's
 * tab, whose Salon draws its Terminal Mode pane here.
 */
@Component({
  selector: 'qt-terminal-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabPortalHost],
  host: { class: 'contents' },
  template: `<qt-tab-portal-host kind="terminal" [chatId]="chatId()" />`,
})
export class TerminalView {
  private readonly tab = inject(WorkspaceTabRef).tab;
  protected readonly chatId = computed(() => (this.tab().payload as TerminalTabPayload).chatId);
}
