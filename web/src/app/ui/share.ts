// `lib/share-utils.ts` reads the Electron shell's bridge (`window.quilltap`),
// whose types are a global declaration the web app's tsconfig does not list.
/// <reference path="../../../../types/quilltap-bridge.d.ts" />
import { inject, Injectable } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import {
  canShareFile as canShareFileNow,
  shareBlob as shareBlobNow,
  shareFileFromUrl,
  shareSupport,
  type ShareAnchor,
  type ShareBlobRequest,
  type ShareFileRequest,
  type ShareOutcome,
  type ShareSupport,
} from '@/lib/share-utils';

import { ToastService } from './toast.service';

/** The control that was pressed: the share menu opens beneath it. */
export type ShareSource = Element | null | undefined;

function anchorOf(source: ShareSource): ShareAnchor | undefined {
  if (!source) return undefined;
  const rect = source.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom };
}

/**
 * Share controls for a component: whether to show one, and what it does. The
 * port of `useShare` (`hooks/useShare.ts`).
 *
 * The route (the Electron shell, the browser's Web Share API, or none) is
 * chosen by `lib/share-utils.ts`, the one door to the system share sheet; this
 * adds the toasts and the menu anchor. A component hides its Share control
 * unless `canShareFile` says yes; it never disables one.
 *
 * @example
 * protected readonly share = inject(ShareService);
 * // template:
 * // @if (share.canShareFile(filename())) {
 * //   <button #button type="button" (click)="share.shareFile({ url: url(), filename: filename() }, button)">Share…</button>
 * // }
 */
@Injectable({ providedIn: 'root' })
export class ShareService {
  private readonly toasts = inject(ToastService);

  /** Which route can share from this page: the shell, the browser, or none. */
  support(): ShareSupport {
    return shareSupport();
  }

  /** Whether to show a Share control for a file of this name and type. */
  canShareFile(filename: string, mimeType?: string | null): boolean {
    return this.support() !== 'none' && canShareFileNow(filename, mimeType);
  }

  /** Share a file the app serves, by the URL its bytes come from. */
  shareFile(request: Omit<ShareFileRequest, 'anchor'>, source?: ShareSource): Promise<void> {
    return this.report(shareFileFromUrl({ ...request, anchor: anchorOf(source) }));
  }

  /** Share bytes made in the page. */
  shareBlob(request: Omit<ShareBlobRequest, 'anchor'>, source?: ShareSource): Promise<void> {
    return this.report(shareBlobNow({ ...request, anchor: anchorOf(source) }));
  }

  private async report(attempt: Promise<ShareOutcome>): Promise<void> {
    try {
      const outcome = await attempt;
      if (outcome === 'retry') {
        this.toasts.info('The parcel is wrapped and waiting. Press Share once more to send it on its way.');
      }
    } catch (error) {
      console.error('Failed to share', { error: getErrorMessage(error) });
      this.toasts.error('Alas, the parcel would not be handed over.');
    }
  }
}
