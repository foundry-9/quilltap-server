import { ChangeDetectionStrategy, Component, effect, input, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { MarkdownView } from '../../editor/markdown/markdown-view';

/**
 * A prompt's Markdown, drawn for reading as React draws it with a bare
 * `ReactMarkdown`: no math, no roleplay patterns, and GFM only when asked.
 * The caller gives the element the container's classes.
 *
 * A `qtap://` link is drawn as the inert mark React shows outside a chat;
 * opening one is lane L24's.
 */
@Component({
  selector: 'qt-prompt-markdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownView],
  host: { class: 'block' },
  template: `
    @if (html(); as drawn) {
      <qt-markdown-view [html]="drawn" (rendered)="dress($event)" />
    }
  `,
})
export class PromptMarkdown {
  readonly content = input.required<string>();
  /** Tables, strikethrough, task lists and bare links. */
  readonly gfm = input(false);
  protected readonly html = signal('');

  constructor() {
    effect((onCleanup) => {
      const content = this.content();
      const gfm = this.gfm();
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      import('@/lib/ui/character/render-prompt-markdown')
        .then(({ renderPromptMarkdown }) => renderPromptMarkdown(content, { gfm }))
        .then(
          (html) => {
            if (!cancelled) this.html.set(html);
          },
          (error: unknown) => console.error('[PromptMarkdown] Failed to render', { error: getErrorMessage(error) }),
        );
    });
  }

  protected dress(root: HTMLElement): void {
    for (const link of [...root.querySelectorAll('a[href^="qtap://" i]')]) {
      const mark = document.createElement('span');
      mark.className = 'qt-qtap-doc qt-qtap-doc--inert';
      mark.dataset['href'] = link.getAttribute('href') ?? '';
      const icon = document.createElement('span');
      icon.className = 'qt-icon qt-qtap-doc-icon';
      icon.dataset['icon'] = 'file';
      icon.setAttribute('aria-hidden', 'true');
      mark.append(icon, ...link.childNodes);
      link.replaceWith(mark);
    }
  }
}
