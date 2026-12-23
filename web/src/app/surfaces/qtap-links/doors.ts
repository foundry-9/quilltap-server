/**
 * What a followed `qtap://` link opens that another lane owns. Each door has
 * no provider until that lane ports its piece; the lane provides it at the
 * root and edits nothing here.
 */

import type { QtapUriParts } from '@/lib/doc-edit/qtap-uri';

/** Opens a document beside its chat (`lib/hooks/open-document-in-chat.ts`, lane L8). */
export abstract class ChatDocumentOpener {
  /** The store goes by its id where the address resolved to one. Rejects with what went wrong. */
  abstract open(
    chatId: string,
    document: { filePath: string; scope: QtapUriParts['scope']; mountPoint?: string; mode: 'split' },
  ): Promise<void>;
}

/** Shows one picture over the whole window (`components/chat/ImageModal.tsx`, lane L3). */
export abstract class ChatImageViewer {
  abstract open(image: { src: string; filename: string }): void;
}
