import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, effect, inject, input, output } from '@angular/core';

import type { DialogueDetection, RenderingPattern } from '@/lib/schemas/template.types';

import { sanitizeMarkdownHtml } from './sanitize-html';

/**
 * What the full React render adds to the renderer's HTML with plain markup
 * (`components/chat/MessageContent.tsx`), done here on the sanitised nodes:
 *  - a table sits in a `div.overflow-x-auto`, so a wide one scrolls instead of
 *    stretching the page;
 *  - a link carries `qt-link`;
 *  - inline code (a `code` outside a `pre`) carries `qt-code-inline`.
 */
function dressAsFullRender(nodes: DocumentFragment): void {
  for (const table of [...nodes.querySelectorAll('table')]) {
    const wrapper = table.ownerDocument.createElement('div');
    wrapper.className = 'overflow-x-auto';
    table.replaceWith(wrapper);
    wrapper.appendChild(table);
  }
  for (const link of nodes.querySelectorAll('a')) link.classList.add('qt-link');
  for (const code of nodes.querySelectorAll('code')) {
    if (!code.closest('pre')) code.classList.add('qt-code-inline');
  }
}

/** What one draw is made from. */
interface Draw {
  content: string;
  html: string | null;
  renderingPatterns: RenderingPattern[] | undefined;
  dialogueDetection: DialogueDetection | null | undefined;
  displayQuotes: boolean;
}

/**
 * Whether `next` is `drawn` with more words after it, as a reply is while it
 * arrives. A render of `drawn` is then worth showing though `next` is wanted:
 * once a render takes longer than the gap between two updates none is ever of
 * the newest words, and a long reply would stand still until its end. A render
 * of other words, or in another style, would only flash up and go.
 */
function isGrowthOf(next: Draw | null, drawn: Draw): boolean {
  return (
    !!next &&
    !next.html &&
    drawn.content !== '' &&
    next.content.startsWith(drawn.content) &&
    next.renderingPatterns === drawn.renderingPatterns &&
    next.dialogueDetection === drawn.dialogueDetection &&
    next.displayQuotes === drawn.displayQuotes
  );
}

/**
 * Markdown, drawn: a message, a document, a help page. The Angular side of
 * `LazyMessageContent` and `MessageContent` (`components/chat/`).
 *
 * `content` is rendered in the browser by the function the server pre-renders
 * with (`renderMarkdownHtml`, `lib/services/markdown-render-html.ts`): GFM,
 * math, highlighted code, the roleplay template's patterns and dialogue
 * detection, optional curled quotes. The pipeline is loaded on first use, in
 * a chunk of its own. When `html` is given (a message's `renderedHtml`, which
 * the server made with the same function) nothing is rendered and that HTML
 * is shown, as React's fast path shows it; the caller decides when it may be
 * used (React does not use it for a message with a `qtap://` address, a name
 * chip, a diagram, or an image while images are hidden).
 *
 * Either way the HTML goes through the one sanitising door
 * (`sanitizeMarkdownHtml`) and its nodes are placed in this element. Nothing
 * here uses `innerHTML` or Angular's `bypassSecurityTrust*`.
 *
 * The element is the container, so the caller gives it the container's
 * classes. React's are:
 *  - a message, from server HTML: `qt-chat-message-content qt-prose prose prose-sm qt-prose-auto`
 *    and the caller's own (`LazyMessageContent`);
 *  - a message, rendered in the browser: the same and `message-content`
 *    (`MessageContent`).
 *
 * `rendered` fires each time the element's content has been replaced. What
 * React draws as components is attached then, by the surface that needs it,
 * and is not drawn here: the code block's copy button, `qtap://` links, name
 * chips, router navigation for in-app links, images from a document store,
 * hidden images. A diagram fence is a code block here; a surface draws it
 * through `renderDiagramFence`'s port.
 *
 * @example
 * <qt-markdown-view
 *   class="qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content"
 *   [content]="message.content"
 *   [renderingPatterns]="template.renderingPatterns"
 *   (rendered)="attach($event)"
 * />
 */
@Component({
  selector: 'qt-markdown-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: '',
})
export class MarkdownView {
  /** The Markdown to draw. */
  readonly content = input('');
  /**
   * HTML the server already rendered from `content` (`renderedHtml`). When it
   * is not empty it is shown, sanitised, and `content` is not rendered.
   */
  readonly html = input<string | null | undefined>(null);
  /** Patterns for styling roleplay text; the defaults when absent or empty. */
  readonly renderingPatterns = input<RenderingPattern[] | undefined>(undefined);
  /** Paragraph-level dialogue detection; the default when absent or null. */
  readonly dialogueDetection = input<DialogueDetection | null | undefined>(undefined);
  /** `smartTypographySettings.displayQuotes`: curl straight quotes on the way to the screen. */
  readonly displayQuotes = input(false);

  /** The element, each time its content has been replaced. */
  readonly rendered = output<HTMLElement>();

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** The draws asked for, counted, with what the newest one draws. */
  private latest = 0;
  private wanted: Draw | null = null;
  /** The draw on the page: a render that finishes after a later one was placed is dropped. */
  private placed = 0;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
    });
    effect(() => {
      const html = this.html();
      const content = this.content();
      const options = {
        renderingPatterns: this.renderingPatterns(),
        dialogueDetection: this.dialogueDetection(),
        displayQuotes: this.displayQuotes(),
      };
      const turn = ++this.latest;
      const draw: Draw = { content, html: html || null, ...options };
      this.wanted = draw;
      if (html) {
        this.placed = turn;
        this.place(sanitizeMarkdownHtml(html));
        return;
      }
      void this.render(content, options).then((nodes) => {
        if (turn < this.placed || this.destroyed) return;
        if (turn !== this.latest && !isGrowthOf(this.wanted, draw)) return;
        this.placed = turn;
        this.place(nodes);
      });
    });
  }

  /** Render `content` and sanitise it; on a failure, the content as plain text in one paragraph. */
  private async render(
    content: string,
    options: { renderingPatterns?: RenderingPattern[]; dialogueDetection?: DialogueDetection | null; displayQuotes: boolean },
  ): Promise<DocumentFragment> {
    try {
      const { renderMarkdownHtml } = await import('@/lib/services/markdown-render-html');
      const nodes = sanitizeMarkdownHtml(await renderMarkdownHtml(content, options));
      dressAsFullRender(nodes);
      return nodes;
    } catch (error) {
      console.error('[MarkdownView] Failed to render markdown', { contentLength: content.length }, error);
      // The server's fallback (`markdownFallbackHtml`), built as nodes.
      const nodes = document.createDocumentFragment();
      const paragraph = document.createElement('p');
      paragraph.textContent = content;
      nodes.appendChild(paragraph);
      return nodes;
    }
  }

  private place(nodes: DocumentFragment): void {
    this.element.replaceChildren(nodes);
    this.rendered.emit(this.element);
  }
}
