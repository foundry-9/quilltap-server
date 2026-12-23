import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import type { DocumentTabPayload } from '@/lib/workspace/types';

import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { TabPortalHost } from '../terminal/tab-portal-host';

/**
 * The document workspace tab: the port of `DocumentView`
 * (`components/workspace/TerminalDocumentViews.tsx`). It belongs to a chat's
 * tab, whose Salon draws the document's pane here (`qt-chat-document-panes`).
 */
@Component({
  selector: 'qt-document-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabPortalHost],
  host: { class: 'contents' },
  template: `<qt-tab-portal-host kind="document" [chatId]="payload().chatId" [docId]="payload().chatDocumentId" />`,
})
export class DocumentView {
  private readonly tab = inject(WorkspaceTabRef).tab;
  protected readonly payload = computed(() => this.tab().payload as DocumentTabPayload);
}
