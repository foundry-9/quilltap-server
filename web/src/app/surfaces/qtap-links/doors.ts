/**
 * What a followed `qtap://` link opens that another folder owns, each provided
 * at the root (`app.config.ts`).
 */

import type { QtapUriParts } from '@/lib/doc-edit/qtap-uri';

/** Opens a document beside its chat (`lib/hooks/open-document-in-chat.ts`). */
export abstract class ChatDocumentOpener {
  /** The store goes by its id where the address resolved to one. Rejects with what went wrong. */
  abstract open(
    chatId: string,
    document: { filePath: string; scope: QtapUriParts['scope']; mountPoint?: string; mode: 'split' },
  ): Promise<void>;
}

/** Shows one picture over the whole window (`components/chat/ImageModal.tsx`). */
export abstract class ChatImageViewer {
  abstract open(image: { src: string; filename: string }): void;
}
