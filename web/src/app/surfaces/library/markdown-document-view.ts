import { ChangeDetectionStrategy, Component, DestroyRef, Injector, computed, effect, inject, input, output, runInInjectionContext, signal } from '@angular/core';

import { parseQtapUri } from '@/lib/doc-edit/qtap-uri';
import { getErrorMessage } from '@/lib/error-utils';
import { findFileByName, formatFrontmatterValue, parseFrontmatter, processWikilinks } from '@/lib/library/markdown-document';
import type { FileInfo } from '@/lib/library/preview-file';
import { isDiagramLinkTarget, isRelativeDiagramLinkTarget } from '@/lib/markdown/diagrams';

import { MarkdownView } from '../../editor/markdown/markdown-view';
import { DOCUMENT_EMBEDS, type EmbedDocument } from './doors';

/** A link to a listed file was followed. */
export interface DocumentNavigation {
  file: FileInfo;
  heading?: string;
}

const NO_FILES: readonly FileInfo[] = [];
const WIKILINK = '#wikilink/';

/** The file and heading an in-library link names. */
function linkTarget(href: string): { name: string; heading?: string } {
  if (href.startsWith(WIKILINK)) {
    const [name, heading] = href.slice(WIKILINK.length).split('/');
    return { name: decodeURIComponent(name), heading: heading ? decodeURIComponent(heading) : undefined };
  }
  const [path, heading] = href.split('#');
  return { name: decodeURIComponent(path.split('/').pop() || path), heading: heading ? decodeURIComponent(heading) : undefined };
}

function element(tag: string, className: string): HTMLElement {
  const made = document.createElement(tag);
  made.className = className;
  return made;
}

/**
 * One Markdown document, drawn for reading: its frontmatter as a table, its
 * wikilinks, math, and what it embeds. The port of `MarkdownDocumentView`
 * (`components/files/FilePreview/MarkdownDocumentView.tsx`); the host owns the
 * scroll container.
 *
 * The HTML goes to the page through `qt-markdown-view`'s one door. Diagrams
 * and `qtap://` links are other lanes' (`DOCUMENT_EMBEDS`): until one is
 * provided a diagram fence stays its code, a diagram link its label and a
 * `qtap://` link the inert mark React draws outside a chat.
 */
@Component({
  selector: 'qt-markdown-document-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownView],
  host: { class: 'contents' },
  template: `
    <div class="qt-file-preview-panel">
      @if (facts().length > 0) {
        <div class="qt-frontmatter">
          <div class="qt-frontmatter-title">Document Info</div>
          <table class="qt-frontmatter-table">
            <tbody>
              @for (fact of facts(); track fact.key) {
                <tr><th>{{ fact.key }}</th><td>{{ fact.value }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      }
      @if (html(); as rendered) {
        <qt-markdown-view class="qt-markdown" [html]="rendered" (rendered)="dress($event)" />
      } @else {
        <div class="qt-markdown"></div>
      }
    </div>
  `,
})
export class MarkdownDocumentView {
  /** The whole file, frontmatter included. */
  readonly content = input.required<string>();
  /** The files a wikilink or relative link may open; any other is drawn as broken and does nothing. */
  readonly files = input<readonly FileInfo[]>(NO_FILES);
  /** Where the document is kept: what a relative diagram link is read against (#769). */
  readonly keptAt = input<EmbedDocument | null>(null);

  readonly navigated = output<DocumentNavigation>();
  /** The document has been drawn, or drawn afresh. */
  readonly drawn = output<void>();

  private readonly parsed = computed(() => {
    const { data, content } = parseFrontmatter(this.content());
    return { data, body: processWikilinks(content) };
  });
  protected readonly facts = computed(() =>
    Object.entries(this.parsed().data).map(([key, value]) => ({ key, value: formatFrontmatterValue(value) })),
  );
  protected readonly html = signal('');

  private readonly embeds = inject(DOCUMENT_EMBEDS);
  private readonly injector = inject(Injector);
  private undoEmbeds: Array<() => void> = [];
  /** The links drawn as buttons, so a changed file list redraws which are broken. */
  private links: Array<{ button: HTMLButtonElement; name: string }> = [];

  constructor() {
    effect((onCleanup) => {
      const body = this.parsed().body;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      import('@/lib/library/render-markdown-document')
        .then(({ renderMarkdownDocument }) => renderMarkdownDocument(body))
        .then(
          (html) => {
            if (!cancelled) this.html.set(html);
          },
          (error: unknown) => console.error('[MarkdownDocumentView] Failed to render', { error: getErrorMessage(error) }),
        );
    });
    effect(() => {
      this.files();
      this.markBroken();
    });
    inject(DestroyRef).onDestroy(() => this.clearEmbeds());
  }

  protected dress(root: HTMLElement): void {
    this.clearEmbeds();
    this.links = [];
    for (const image of [...root.querySelectorAll('img')]) this.dressDiagramLink(image);
    for (const link of [...root.querySelectorAll('a')]) this.dressLink(link);
    this.markBroken();
    this.undoEmbeds = this.embeds.map((embed) => runInInjectionContext(this.injector, () => embed(root, this.keptAt())));
    this.drawn.emit();
  }

  private clearEmbeds(): void {
    for (const undo of this.undoEmbeds) undo();
    this.undoEmbeds = [];
  }

  private dressLink(link: HTMLAnchorElement): void {
    const href = link.getAttribute('href') ?? '';
    if (href.toLowerCase().startsWith('qtap://')) {
      try {
        parseQtapUri(href);
      } catch {
        link.replaceWith(...link.childNodes);
        return;
      }
      const mark = element('span', 'qt-qtap-doc qt-qtap-doc--inert');
      mark.dataset['href'] = href;
      const icon = element('span', 'qt-icon qt-qtap-doc-icon');
      icon.dataset['icon'] = 'file';
      icon.setAttribute('aria-hidden', 'true');
      mark.append(icon, ...link.childNodes);
      link.replaceWith(mark);
      return;
    }
    const web = /^(https?:|mailto:)/i.test(href);
    if (web || !href || (href.startsWith('#') && !href.startsWith(WIKILINK))) return;

    // A button, so nothing the browser does with a link can happen.
    const button = document.createElement('button');
    button.type = 'button';
    button.append(...link.childNodes);
    const { name, heading } = linkTarget(href);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const file = findFileByName([...this.files()], name);
      if (file) this.navigated.emit({ file, heading });
    });
    link.replaceWith(button);
    this.links.push({ button, name });
  }

  private markBroken(): void {
    const files = [...this.files()];
    for (const { button, name } of this.links) {
      const exists = findFileByName(files, name) !== null;
      button.className = exists ? 'qt-wikilink cursor-pointer' : 'qt-wikilink qt-wikilink-broken';
      if (exists) button.removeAttribute('title');
      else button.title = 'File not found';
    }
  }

  /** An image whose target is a diagram file: its label, until its source is read and drawn (#768, #769). */
  private dressDiagramLink(image: HTMLImageElement): void {
    const src = image.getAttribute('src') ?? '';
    const relative = isRelativeDiagramLinkTarget(src);
    if (!relative && !isDiagramLinkTarget(src)) return;
    let mark: HTMLElement;
    if (relative || /^qtap:/i.test(src)) {
      mark = element('span', 'qt-diagram-link qt-diagram-link--unread');
      mark.title = src;
    } else {
      mark = element('a', 'qt-link qt-diagram-link--unread');
      mark.setAttribute('href', src);
      mark.setAttribute('target', '_blank');
      mark.setAttribute('rel', 'noopener noreferrer');
    }
    mark.dataset['href'] = src;
    mark.textContent = image.alt || src;
    const paragraph = image.parentElement?.localName === 'p' ? image.parentElement : null;
    image.replaceWith(mark);
    // A drawing is block content, which a paragraph may not hold.
    if (paragraph) {
      const block = element('div', 'qt-diagram-link-block');
      block.append(...paragraph.childNodes);
      paragraph.replaceWith(block);
    }
  }
}
