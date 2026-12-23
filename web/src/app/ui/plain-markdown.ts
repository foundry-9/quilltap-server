import { effect, signal, type Signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

/**
 * Markdown as HTML the way a bare `<ReactMarkdown>` draws it (a preview, a
 * note): CommonMark only, with none of what a chat message or a document adds.
 * Hand the result to `qt-markdown-view`'s `html`, which sanitises it and puts
 * it in the page; it is empty until the first render is done. The renderer is
 * loaded on first use. Call it in an injection context.
 *
 * @example
 * protected readonly html = plainMarkdown(() => this.preview().body);
 * // <qt-markdown-view class="prose prose-sm qt-prose-auto max-w-none" [html]="html()" />
 */
export function plainMarkdown(content: () => string): Signal<string> {
  const html = signal('');
  effect((onCleanup) => {
    const markdown = content();
    let current = true;
    onCleanup(() => {
      current = false;
    });
    import('@/lib/markdown/plain-html')
      .then(({ renderPlainMarkdown }) => renderPlainMarkdown(markdown))
      .then(
        (rendered) => {
          if (current) html.set(rendered);
        },
        (error: unknown) => console.error('[plainMarkdown] Failed to render', { error: getErrorMessage(error) }),
      );
  });
  return html.asReadonly();
}
