import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { MarkdownView } from '../../../editor/markdown/markdown-view';
import { plainMarkdown } from '../../../ui/plain-markdown';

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
    @if (html(); as drawn) {
      <qt-markdown-view [html]="drawn" (rendered)="rendered.emit($event)" />
    }
  `,
})
export class PlainMarkdown {
  readonly content = input.required<string>();
  /** GitHub's additions: tables, strikethrough, bare addresses. */
  readonly gfm = input(false);
  readonly rendered = output<HTMLElement>();

  protected readonly html = plainMarkdown(this.content, this.gfm);
}
