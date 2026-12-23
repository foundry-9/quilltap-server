import { ChangeDetectionStrategy, Component, effect, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { MarkdownView } from '../../../editor/markdown/markdown-view';

/**
 * Markdown drawn as bare elements, as react-markdown draws it with no
 * components of ours: the Almanack's report and a prompt template's preview.
 * The HTML reaches the page through `qt-markdown-view`'s one door;
 * `rendered` hands over the element for the classes a surface puts on it.
 */
@Component({
  selector: 'qt-plain-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownView],
  host: { class: 'block' },
  template: `
    @if (html(); as rendered) {
      <qt-markdown-view [html]="rendered" (rendered)="tidy($event)" />
    }
  `,
})
export class PlainMarkdown {
  readonly content = input.required<string>();
  /** GitHub's additions: tables, strikethrough, bare addresses. */
  readonly gfm = input(false);
  readonly rendered = output<HTMLElement>();

  protected readonly html = signal('');

  constructor() {
    effect((onCleanup) => {
      const content = this.content();
      const gfm = this.gfm();
      let current = true;
      onCleanup(() => {
        current = false;
      });
      import('@/lib/markdown/render-plain-markdown')
        .then(({ renderPlainMarkdown }) => renderPlainMarkdown(content, { gfm }))
        .then(
          (html) => {
            if (current) this.html.set(html);
          },
          (error: unknown) => console.error('[PlainMarkdown] Failed to render', { error: getErrorMessage(error) }),
        );
    });
  }

  protected tidy(root: HTMLElement): void {
    // react-markdown takes the address off a link it does not know the scheme
    // of, so a `qtap://` link is only its words here (its own mark is L24's).
    for (const link of root.querySelectorAll('a')) {
      if (/^qtap:/i.test(link.getAttribute('href') ?? '')) link.removeAttribute('href');
    }
    this.rendered.emit(root);
  }
}
