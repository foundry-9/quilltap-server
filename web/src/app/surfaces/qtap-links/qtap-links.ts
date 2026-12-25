import { Injectable, inject } from '@angular/core';

import type { QtapUriParts } from '@/lib/doc-edit/qtap-uri';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  basename,
  buildQtapTargetUrl,
  chatIdForLink,
  standaloneTarget,
  type QtapLinkOrigin,
  type QtapTargetResolution,
} from '@/lib/ui/qtap-link';
import { standaloneDocKey, type DocumentStandaloneTabPayload } from '@/lib/workspace/types';

import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { ChatDocumentOpener, ChatImageViewer } from './doors';

const NOWHERE: QtapTargetResolution = { exists: false, kind: 'other' };

/**
 * Finds and opens what a `qtap://` address names.
 *
 * The chat a link belongs to is the tab it is drawn in, and nothing else
 * (#248): a link in a Salon opens in that chat, one anywhere else opens
 * chat-less, so no conversation hears of it. The page is always the
 * workspace, so only the tab is asked, never the address.
 */
@Injectable({ providedIn: 'root' })
export class QtapLinks {
  private readonly workspace = inject(WorkspaceService);
  private readonly toasts = inject(ToastService);
  private readonly documents = inject(ChatDocumentOpener);
  private readonly images = inject(ChatImageViewer);

  /**
   * One question per target and chat. Only a target that was found is kept for
   * the life of the page: one that was not there, or a check that failed, is
   * asked about again by the next link drawn (#885).
   */
  private readonly asked = new Map<string, Promise<QtapTargetResolution>>();

  /** Whether the target is there and what it is. A failure answers "not there". */
  resolve(parts: QtapUriParts, origin: QtapLinkOrigin): Promise<QtapTargetResolution> {
    const chatId = this.chatOf(origin);
    const target = chatId ? null : standaloneTarget(parts);
    if (!chatId && !target) return Promise.resolve(NOWHERE);

    const key = `${chatId ?? 'standalone'}|${parts.scope}|${parts.mountPoint ?? ''}|${parts.path}`;
    const known = this.asked.get(key);
    if (known) return known;

    const post = (url: string, body: unknown) =>
      apiFetch<QtapTargetResolution>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const request = chatId
      ? post(`/api/v1/chats/${chatId}?action=resolve-document`, {
          filePath: parts.path,
          scope: parts.scope,
          mountPoint: parts.mountPoint,
        })
      : post('/api/v1/documents?action=resolve-document', target);
    const answer = request
      .then(({ exists, kind, mountPointId }) => ({ exists, kind, mountPointId: mountPointId ?? null }))
      .catch(() => NOWHERE);
    this.asked.set(key, answer);
    void answer.then(({ exists }) => {
      if (!exists) this.asked.delete(key);
    });
    return answer;
  }

  /** Open a target {@link resolve} found. */
  open(parts: QtapUriParts, resolution: QtapTargetResolution, href: string, origin: QtapLinkOrigin): void {
    if (resolution.kind === 'other') {
      this.toasts.warning(`We do not have a way to open ${href} yet.`);
      return;
    }
    const chatId = this.chatOf(origin);
    if (!chatId) this.openAlone(parts, resolution, href);
    else if (resolution.kind === 'image') this.openImage(chatId, parts, href);
    else void this.openInChat(chatId, parts, resolution);
  }

  private chatOf(origin: QtapLinkOrigin): string | null {
    return chatIdForLink(this.workspace.state(), null, origin.tabId);
  }

  /** Not in a chat: a document tab of its own, so no conversation hears of it (#248). */
  private openAlone(parts: QtapUriParts, resolution: QtapTargetResolution, href: string): void {
    const target = standaloneTarget(parts);
    if (!target) {
      this.toasts.warning(`Open ${href} from its chat.`);
      return;
    }
    const title = basename(target.filePath) || href;
    // The store by id where the address resolved to one: the tab (and a
    // bookmark of it) then survives a rename of the store.
    const mountPoint = resolution.mountPointId ?? target.mountPoint ?? null;
    const payload: DocumentStandaloneTabPayload = {
      docKey: standaloneDocKey(target.scope, mountPoint, target.filePath),
      scope: target.scope,
      mountPoint,
      filePath: target.filePath,
      displayTitle: title,
    };
    this.workspace.openTab('document-standalone', payload, { title, focus: true });
  }

  private openImage(chatId: string, parts: QtapUriParts, href: string): void {
    this.images.open({ src: buildQtapTargetUrl(chatId, parts), filename: basename(parts.path) || href });
  }

  private async openInChat(chatId: string, parts: QtapUriParts, resolution: QtapTargetResolution): Promise<void> {
    this.workspace.openTab('salon', { chatId }, { focus: true });
    try {
      await this.documents.open(chatId, {
        filePath: parts.path,
        scope: parts.scope,
        mountPoint: resolution.mountPointId ?? parts.mountPoint,
        mode: 'split',
      });
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to open document'));
    }
  }
}
