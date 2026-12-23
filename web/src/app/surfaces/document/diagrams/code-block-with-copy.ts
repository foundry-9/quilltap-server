import { ChangeDetectionStrategy, Component, computed, effect, input, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { copyToClipboard } from '../../../ui/copy-to-clipboard';
import type { ColouredPiece } from '../../library/highlight-source';

/**
 * A fenced block as code, coloured, with a copy button: the port of
 * `CodeBlockWithCopy` (`components/chat/CodeBlockWithCopy.tsx`). The colours
 * and the box are One Dark's, whatever the theme, as React's highlighter
 * writes them inline.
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
    <div
      class="qt-code-block-container"
      style="position: relative; width: 100%; max-width: 100%; box-sizing: border-box; overflow: hidden; border-radius: 0.375rem; margin-top: 0.5rem; margin-bottom: 0.5rem"
    >
      <button
        type="button"
        class="qt-copy-button qt-code-block-copy"
        [class.qt-copy-button-success]="clipboard.copied()"
        [title]="clipboard.copied() ? 'Copied!' : 'Copy to clipboard'"
        (click)="clipboard.copy(code())"
      >{{ clipboard.copied() ? '✓' : '📋' }}<span class="qt-copy-button-text">{{ clipboard.copied() ? 'Copied' : 'Copy' }}</span></button>
      @if (language() === 'text') {
        <pre
          style="margin: 0; padding: 2.5rem 1rem 1rem; white-space: pre-wrap; word-break: break-word; overflow-wrap: break-word; width: 100%; max-width: 100%; box-sizing: border-box; overflow: hidden; background: rgb(40, 44, 52); color: #abb2bf; font-family: var(--qt-code-font, monospace); font-size: 0.875rem; line-height: 1.5"
        ><code>{{ text() }}</code></pre>
      } @else {
        <div
          style="margin: 0; padding: 2.5rem 1rem 1rem; white-space: pre-wrap; word-break: break-word; overflow-wrap: break-word; width: 100%; max-width: 100%; box-sizing: border-box; overflow: hidden; background: hsl(220, 13%, 18%); color: hsl(220, 14%, 71%); text-shadow: 0 1px rgba(0, 0, 0, 0.3); font-family: 'Fira Code', 'Fira Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace; line-height: 1.5; tab-size: 2; border-radius: 0.3em"
        ><code style="white-space: pre-wrap; word-break: break-word; overflow-wrap: break-word; background: hsl(220, 13%, 18%); color: hsl(220, 14%, 71%); font-family: inherit; line-height: 1.5">@if (lines(); as coloured) {@for (line of coloured; track $index) {<span style="display: block; overflow-wrap: break-word">@for (piece of line; track $index) {<span [style.color]="piece.color" [style.font-style]="piece.italic ? 'italic' : null" [style.font-weight]="piece.bold ? 'bold' : null">{{ piece.text }}</span>}{{ newline }}</span>}} @else {{{ text() }}}</code></div>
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
