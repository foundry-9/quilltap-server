import { ChangeDetectionStrategy, Component, computed, effect, input, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { copyToClipboard } from '../../../ui/copy-to-clipboard';
import type { ColouredPiece } from '../../library/highlight-source';

/**
 * A fenced block as code, coloured, with a copy button. The colours, the font
 * and the box are the theme's (`qt-code-source`, `qt-code-token-*`).
 *
 * The grammars are fetched the first time a block needs them; the plain text
 * stands until then.
 *
 * @example
 * <qt-code-block-with-copy [code]="source()" language="mermaid" />
 */
@Component({
  selector: 'qt-code-block-with-copy',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <div class="qt-code-block-container">
      <button
        type="button"
        class="qt-copy-button qt-code-block-copy"
        [class.qt-copy-button-success]="clipboard.copied()"
        [title]="clipboard.copied() ? 'Copied!' : 'Copy to clipboard'"
        (click)="clipboard.copy(code())"
      >{{ clipboard.copied() ? '✓' : '📋' }}<span class="qt-copy-button-text">{{ clipboard.copied() ? 'Copied' : 'Copy' }}</span></button>
      @if (language() === 'text') {
        <pre class="qt-code-source qt-code-source-wrapped"><code>{{ text() }}</code></pre>
      } @else {
        <div class="qt-code-source qt-code-source-wrapped"><code>@if (lines(); as coloured) {@for (line of coloured; track $index) {<span class="qt-code-source-line">@for (piece of line; track $index) {<span [class]="piece.className" [style.font-style]="piece.italic ? 'italic' : null" [style.font-weight]="piece.bold ? 'bold' : null">{{ piece.text }}</span>}{{ newline }}</span>}} @else {{{ text() }}}</code></div>
      }
    </div>
  `,
})
export class CodeBlockWithCopy {
  readonly code = input.required<string>();
  /** The fence's language, or `text`. */
  readonly language = input.required<string>();

  protected readonly clipboard = copyToClipboard();
  protected readonly newline = '\n';
  protected readonly text = computed(() => this.code().replace(/\n$/, ''));
  protected readonly lines = signal<ColouredPiece[][] | null>(null);

  constructor() {
    effect((onCleanup) => {
      const text = this.text();
      const language = this.language();
      this.lines.set(null);
      if (language === 'text') return;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      import('../../library/highlight-source').then(
        ({ highlightSource }) => {
          if (!cancelled) this.lines.set(highlightSource(text, language));
        },
        (error: unknown) => console.warn('[CodeBlockWithCopy] The highlighter would not load', { error: getErrorMessage(error) }),
      );
    });
  }
}
