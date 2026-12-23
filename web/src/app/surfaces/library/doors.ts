import { InjectionToken } from '@angular/core';

import type { DiagramStyle } from '@/lib/markdown/diagrams';

/**
 * What the Library's dialogs open that another lane owns. Each door has no
 * provider until that lane ports its piece; the lane provides it at the root
 * and edits nothing here.
 */

/** What a picture is generated for. */
export interface ImageGenerationRequest {
  contextType?: 'CHARACTER' | 'CHAT' | 'THEME';
  contextId?: string;
  orientation?: 'portrait' | 'landscape' | 'square';
}

/** The Generate with AI dialog (`components/images/image-generation-dialog.tsx`, lane L30). */
export abstract class ImageGenerationDoor {
  /** Open the dialog; answers the link ids of the pictures made, or null when it was closed without any. */
  abstract open(request: ImageGenerationRequest): Promise<string[] | null>;
}

/** Where a drawn document is kept, for what in it is read against its folder. */
export interface EmbedDocument {
  scope: 'document_store' | 'general';
  mountPoint?: string | null;
  filePath: string;
}

/**
 * Draws what a Markdown document embeds once its nodes are in the page, and
 * answers what undoes it. Diagram fences (`pre > code.language-…`) and diagram
 * links (`.qt-diagram-link--unread`) are drawn by `surfaces/document/diagrams/`; `qtap://` links
 * (`.qt-qtap-doc--inert`, with the address in `data-href`) are
 * `surfaces/qtap-links/`'s. It is called in the document view's injection
 * context, so it may ask which workspace tab the document is drawn in. A
 * message says whose hand its diagrams are drawn in; elsewhere they are clean.
 */
export type DocumentEmbed = (root: HTMLElement, document: EmbedDocument | null, diagramStyle?: DiagramStyle) => () => void;

/** Every {@link DocumentEmbed} the app has: `{ provide: DOCUMENT_EMBEDS, useValue: …, multi: true }`. */
export const DOCUMENT_EMBEDS = new InjectionToken<readonly DocumentEmbed[]>('qt document embeds', {
  providedIn: 'root',
  factory: () => [],
});

/** Draws a diagram file's source into an element, and answers what undoes it (`DiagramFile`, lane L8). */
export type DiagramFileDrawer = (host: HTMLElement, diagram: { path: string; source: string; style: 'clean' }) => () => void;

/** The diagram drawer, or null where none is provided (a spec): a diagram file's preview is then an empty frame. */
export const DIAGRAM_FILE_DRAWER = new InjectionToken<DiagramFileDrawer | null>('qt diagram file drawer', {
  providedIn: 'root',
  factory: () => null,
});
