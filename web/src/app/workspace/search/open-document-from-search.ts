/**
 * Click behaviour for a **Documents** result of the search: the port of
 * `lib/hooks/use-open-document-from-search.ts`. Where the document lands
 * depends on what the person is looking at:
 *
 * - **A Salon is focused**: open it *in that chat*, as the composer's document
 *   picker would. The Librarian announces the open, and the chat sees later
 *   saves. That open belongs to the Document Mode lane, behind
 *   {@link DocumentInChatDoor}.
 * - **No Salon focused**: open a `document-standalone` tab in place.
 *   Standalone Document Mode touches no `chat_documents` row, so no
 *   conversation is told of the open or of any edit.
 *
 * Modified clicks (Cmd, Ctrl, Shift, Alt, the middle button) are left alone,
 * so the browser opens the anchor's href, the silent standalone link, in a
 * new tab.
 */

import { inject } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { DocumentSearchResultItem } from '@/lib/schemas/search.types';
import {
  standaloneDocKey,
  type DocumentStandaloneTabPayload,
  type TabKind,
  type WorkspaceState,
} from '@/lib/workspace/types';
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer';

import { ToastService } from '../../ui/toast.service';
import { NotPortedNotice } from '../doors';
import { WorkspaceService } from '../workspace.service';

/** What an in-chat open is asked for (React's `OpenDocumentInChatParams`). */
export interface DocumentInChatParams {
  filePath: string;
  scope: 'document_store' | 'project' | 'general';
  /** Store name or UUID; required for `document_store` scope. */
  mountPoint?: string | null;
  /** Split (side by side) or focus (document alone). */
  mode?: 'split' | 'focus';
}

/** What an in-chat open is given to show the document (React's `OpenDocumentInChatDeps`). */
export interface DocumentInChatDeps {
  /** The workspace's `openTab`. */
  openTab?:
    | ((kind: TabKind, payload?: unknown, opts?: { focus?: boolean; parentTabId?: string; title?: string }) => string)
    | null;
  /** The Salon tab the document belongs under, when it is known. */
  parentTabId?: string;
}

/**
 * Opening a document inside a chat (`openDocumentInChat`,
 * `lib/hooks/open-document-in-chat.ts`): the chat's row, the Librarian's
 * announcement, the document tab. The Document Mode lane provides it. Rejects
 * with the server's sentence when the open fails.
 */
export abstract class DocumentInChatDoor {
  abstract open(chatId: string, params: DocumentInChatParams, deps?: DocumentInChatDeps): Promise<void>;
}

/** The workspace-focused Salon, plus the tab it lives in. */
export interface ActiveSalon {
  chatId: string;
  /** The Salon tab's id, so an opened document can be parented to it. */
  tabId: string;
}

/**
 * Which conversation an "open in the chat" would land in, if any. Follows
 * **focus**, not mere presence: only the focused pane's active tab counts, so
 * a Salon idling in the other pane never captures the open.
 */
export function activeSalonOf(state: WorkspaceState): ActiveSalon | null {
  const tab = focusedActiveTab(state);
  if (tab && tab.kind === 'salon') {
    const chatId = (tab.payload as { chatId?: unknown } | undefined)?.chatId;
    if (typeof chatId === 'string' && chatId.length > 0) {
      return { chatId, tabId: tab.id };
    }
  }
  return null;
}

/** True when the click should be left to the browser (new tab, new window). */
export function isModifiedClick(event: MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * The click handler for a document search result. Call it from the result's
 * `(click)`; it decides between the in-chat and the silent standalone open
 * and leaves modified clicks to the browser. Call in an injection context.
 */
export function injectOpenDocumentFromSearch(): (result: DocumentSearchResultItem, event: MouseEvent) => void {
  const workspace = inject(WorkspaceService);
  const inChat = inject(DocumentInChatDoor, { optional: true });
  const toasts = inject(ToastService);
  const notPorted = inject(NotPortedNotice);

  return (result, event) => {
    if (isModifiedClick(event)) return;
    event.preventDefault();

    const activeSalon = activeSalonOf(workspace.state());
    if (activeSalon) {
      if (!inChat) {
        notPorted.say('Opening a document in a chat');
        return;
      }
      void inChat
        .open(
          activeSalon.chatId,
          {
            filePath: result.relativePath,
            scope: 'document_store',
            mountPoint: result.mountPointId,
            mode: 'split',
          },
          { openTab: workspace.openTab, parentTabId: activeSalon.tabId },
        )
        .catch((error: unknown) => {
          toasts.error(getErrorMessage(error, 'Failed to open document'));
        });
      return;
    }

    const payload: DocumentStandaloneTabPayload = {
      docKey: standaloneDocKey('document_store', result.mountPointId, result.relativePath),
      scope: 'document_store',
      mountPoint: result.mountPointId,
      filePath: result.relativePath,
      displayTitle: result.name,
    };
    workspace.openTab('document-standalone', payload, { title: result.name });
  };
}
