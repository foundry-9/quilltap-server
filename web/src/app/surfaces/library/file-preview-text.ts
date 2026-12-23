import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';

import type { FileInfo } from '@/lib/library/preview-file';
import { getLanguageFromMimeType, isMarkdownFile, shouldUseSyntaxHighlighting } from '@/lib/library/text-preview';

import { copyToClipboard } from '../../ui/copy-to-clipboard';
import type { EmbedDocument } from './doors';
import type { ColouredPiece } from './highlight-source';
import { MarkdownDocumentView, type DocumentNavigation } from './markdown-document-view';

const NO_FILES: readonly FileInfo[] = [];

/**
 * A text file read-only: Markdown drawn, a code file coloured with its lines
 * numbered, anything else as it is. The port of `FilePreviewText`
 * (`components/files/FilePreview/FilePreviewText.tsx`).
 */
@Component({
  selector: 'qt-file-preview-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownDocumentView],
  host: { class: 'contents' },
  template: `
    @if (loading()) {
      <div class="qt-file-preview-loading"><div class="qt-file-preview-loading-text">Loading file...</div></div>
    } @else if (error() || !content()) {
      <div class="qt-file-preview-empty">
        <div class="qt-file-preview-empty-icon">📃</div>
        <p>{{ error() || 'No content available' }}</p>
      </div>
    } @else {
      <div class="qt-file-preview-text-container">
        <button
          type="button"
          class="qt-copy-button"
          [class.qt-copy-button-success]="clipboard.copied()"
          [attr.title]="clipboard.copied() ? 'Copied!' : 'Copy to clipboard'"
          [attr.aria-label]="clipboard.copied() ? 'Copied to clipboard' : 'Copy to clipboard'"
          (click)="clipboard.copy(content()!)"
        >
          <span class="qt-copy-button-icon">{{ clipboard.copied() ? '✓' : '📋' }}</span>
          <span class="qt-copy-button-text">{{ clipboard.copied() ? 'Copied!' : 'Copy' }}</span>
        </button>
        <div #scroller class="qt-file-preview-scroll">
          @if (markdown()) {
            <qt-markdown-document-view [content]="content()!" [files]="files()" [keptAt]="keptAt()" (navigated)="navigated.emit($event)" (drawn)="scrollToTarget()" />
          } @else if (lines(); as coloured) {
            <pre
              style="margin: 0; padding: 1em; overflow: auto; font-size: 0.875rem; line-height: 1.5; tab-size: 2; background: hsl(220, 13%, 18%); color: hsl(220, 14%, 71%); text-shadow: 0 1px rgba(0, 0, 0, 0.3); font-family: 'Fira Code', 'Fira Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace"
            ><code>@for (line of coloured; track $index) {<span style="display: block"><span aria-hidden="true" style="display: inline-block; min-width: 3em; padding-right: 1em; text-align: right; user-select: none; opacity: 0.5">{{ $index + 1 }}</span>@for (piece of line; track $index) {<span [style.color]="piece.color" [style.font-style]="piece.italic ? 'italic' : null" [style.font-weight]="piece.bold ? 'bold' : null">{{ piece.text }}</span>}{{ newline }}</span>}</code></pre>
          } @else {
            <pre class="qt-file-preview-code"><code>{{ content() }}</code></pre>
          }
        </div>
      </div>
    }
  `,
})
export class FilePreviewText {
  readonly file = input.required<FileInfo>();
  /** The file's text, once loaded. */
  readonly content = input.required<string | null>();
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  /** The files a wikilink may open. */
  readonly files = input<readonly FileInfo[]>(NO_FILES);
  /** A heading to scroll to once the file is drawn; the top otherwise. */
  readonly targetHeading = input<string>();

  /** A link to a listed file was followed. */
  readonly navigated = output<DocumentNavigation>();

  protected readonly clipboard = copyToClipboard();
  protected readonly newline = '\n';
  protected readonly markdown = computed(() => isMarkdownFile(this.file()));
  /** A store file's relative diagram links are read against it (#769). */
  protected readonly keptAt = computed<EmbedDocument | null>(() => {
    const { mountPointId, relativePath } = this.file();
    return mountPointId && relativePath ? { scope: 'document_store', mountPoint: mountPointId, filePath: relativePath } : null;
  });
  /** A code file's coloured lines, once the grammars are here; the plain text stands until then. */
  protected readonly lines = signal<ColouredPiece[][] | null>(null);

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect((onCleanup) => {
      const content = this.content();
      const { mimeType, originalFilename } = this.file();
      this.lines.set(null);
      if (!content || this.markdown() || !shouldUseSyntaxHighlighting(mimeType, originalFilename)) return;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      import('./highlight-source').then(
        ({ highlightSource }) => {
          if (!cancelled) this.lines.set(highlightSource(content, getLanguageFromMimeType(mimeType)));
        },
        (error: unknown) => console.warn('[FilePreviewText] The highlighter would not load', { error }),
      );
    });
    effect(() => {
      this.file();
      this.targetHeading();
      if (!this.loading()) this.scrollToTarget();
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** Bring the heading asked for (or the top) into view, once what was asked is drawn. */
  protected scrollToTarget(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const scroller = this.scroller()?.nativeElement;
      if (!scroller) return;
      const target = this.targetHeading()?.toLowerCase();
      const heading = target
        ? [...scroller.querySelectorAll('h1, h2, h3, h4, h5, h6')].find((candidate) => candidate.textContent?.toLowerCase().includes(target))
        : undefined;
      if (heading) heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else scroller.scrollTop = 0;
    }, 50);
  }
}
