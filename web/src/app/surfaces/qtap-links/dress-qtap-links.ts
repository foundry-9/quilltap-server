import { inject, type Provider } from '@angular/core';

import { parseQtapUri, type QtapUriParts } from '@/lib/doc-edit/qtap-uri';
import { qtapLinkTitle, type QtapLinkOrigin } from '@/lib/ui/qtap-link';

import { injectWorkspaceTabId } from '../../workspace/workspace-tab';
import { DOCUMENT_EMBEDS, type DocumentEmbed } from '../library/doors';
import { QtapLinks } from './qtap-links';

/**
 * Bring the `qtap://` links of a drawn document to life: the port of
 * `QtapLink` (`components/qtap/QtapLink.tsx`) for HTML already in the page.
 *
 * The renderer leaves each as an inert mark (`.qt-qtap-doc--inert`, with the
 * address in `data-href`); one whose target is there becomes a link that opens
 * it, and one whose target is not stays as it is. Answers what stops the work,
 * for a document drawn afresh or taken away.
 */
export function dressQtapLinks(root: HTMLElement, links: QtapLinks, origin: QtapLinkOrigin): () => void {
  let gone = false;
  for (const mark of root.querySelectorAll<HTMLElement>('.qt-qtap-doc--inert[data-href]')) {
    const href = mark.dataset['href'] ?? '';
    let parts: QtapUriParts;
    try {
      parts = parseQtapUri(href);
    } catch {
      continue;
    }
    void links.resolve(parts, origin).then((resolution) => {
      if (gone || !resolution.exists) return;
      const link = document.createElement('a');
      link.href = href;
      link.className = 'qt-link qt-qtap-doc';
      link.title = qtapLinkTitle(resolution.kind, href);
      link.addEventListener('click', (event) => {
        event.preventDefault();
        links.open(parts, resolution, href, origin);
      });
      link.append(...mark.childNodes);
      mark.replaceWith(link);
    });
  }
  return () => {
    gone = true;
  };
}

/** The Library's Markdown documents follow their `qtap://` links, from the tab each is drawn in. */
export function provideQtapDocumentLinks(): Provider {
  return {
    provide: DOCUMENT_EMBEDS,
    multi: true,
    useValue: ((root) => dressQtapLinks(root, inject(QtapLinks), { tabId: injectWorkspaceTabId() })) satisfies DocumentEmbed,
  };
}
