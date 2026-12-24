import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  computed,
  effect,
  inject,
  input,
  output,
  runInInjectionContext,
  signal,
  viewChild,
} from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { processContent } from '@/lib/help-guide/topic-content';
import { ApiFetchError } from '@/lib/query/fetcher';

import { MarkdownView } from '../../editor/markdown/markdown-view';
import { Icon } from '../../ui/icon';
import { DOCUMENT_EMBEDS } from '../library/doors';
import { markQtapLink } from '../qtap-links/inert-mark';
import { injectHelpDocument } from './help-data';

/** A link to another help page was followed, from this far down the one being read. */
export interface HelpPageTurn {
  slug: string;
  scrollTop: number;
}

/**
 * One help page, drawn for reading: the port of `HelpTopicReader`
 * (`components/help-chat/HelpTopicReader.tsx`). The sections written for the
 * help characters are left out. A link to another help page turns to it here;
 * one to a screen of the app opens that screen; any other opens outside.
 *
 * The page goes through `qt-markdown-view`'s one door, from the renderer the
 * Library's documents use. Diagram fences are drawn by what
 * `DOCUMENT_EMBEDS` provides (`provideDiagrams`); without it a fence stays its
 * code.
 */
@Component({
  selector: 'qt-help-topic-reader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, MarkdownView],
  host: { class: 'contents' },
  template: `
    <div class="flex flex-col h-full">
      <button type="button" class="qt-help-guide-back" (click)="back.emit()">
        <qt-icon name="arrow-left" class="w-4 h-4" />
        {{ categoryLabel() }}
      </button>
      @if (document.isPending()) {
        <div class="flex-1 flex items-center justify-center qt-text-secondary text-sm">Loading...</div>
      } @else if (error()) {
        <div class="flex-1 flex items-center justify-center qt-text-destructive text-sm">{{ error() }}</div>
      } @else if (html()) {
        <qt-markdown-view class="qt-help-guide-reader" [html]="html()" (rendered)="dress($event)" />
      } @else {
        <div class="qt-help-guide-reader"></div>
      }
    </div>
  `,
})
export class HelpTopicReader {
  /** The page: a file name in `help/` without `.md`. */
  readonly slug = input.required<string>();
  /** Where Back goes, in words. */
  readonly categoryLabel = input.required<string>();
  /** Where to start reading; the top when absent. */
  readonly startAt = input<number>();
  readonly back = output<void>();
  readonly turned = output<HelpPageTurn>();
  /** A link to a screen of the app was followed. */
  readonly navigated = output<string>();

  protected readonly document = injectHelpDocument(this.slug);
  protected readonly error = computed(() => {
    const error = this.document.error();
    if (!error) return null;
    return error instanceof ApiFetchError && error.status === 404 ? 'Document not found' : 'Failed to load document';
  });
  protected readonly html = signal('');
  private readonly page = viewChild(MarkdownView, { read: ElementRef<HTMLElement> });

  private readonly embeds = inject(DOCUMENT_EMBEDS);
  private readonly injector = inject(Injector);
  private undoEmbeds: Array<() => void> = [];

  constructor() {
    effect((onCleanup) => {
      const content = this.document.data()?.document.content;
      let current = true;
      onCleanup(() => {
        current = false;
      });
      this.html.set('');
      if (!content) return;
      import('@/lib/library/render-markdown-document')
        .then(({ renderMarkdownDocument }) => renderMarkdownDocument(processContent(content)))
        .then(
          (html) => {
            if (current) this.html.set(html);
          },
          (error: unknown) => console.error('[HelpTopicReader] Failed to render', { error: getErrorMessage(error) }),
        );
    });
    inject(DestroyRef).onDestroy(() => this.clearEmbeds());
  }

  protected dress(root: HTMLElement): void {
    this.clearEmbeds();
    for (const link of [...root.querySelectorAll('a')]) this.dressLink(link);
    for (const code of root.querySelectorAll('code')) {
      if (!code.className) code.className = 'qt-help-guide-inline-code';
    }
    for (const block of root.querySelectorAll('pre')) block.className = 'qt-help-guide-code-block';
    this.undoEmbeds = this.embeds.map((embed) => runInInjectionContext(this.injector, () => embed(root, null)));
    root.scrollTo(0, this.startAt() ?? 0);
  }

  private dressLink(link: HTMLAnchorElement): void {
    if (markQtapLink(link)) return;
    const href = link.getAttribute('href') ?? '';
    if (href.endsWith('.md')) {
      this.replaceLink(link, 'qt-help-guide-doc-link', () =>
        this.turned.emit({ slug: href.replace(/\.md$/, ''), scrollTop: this.page()?.nativeElement.scrollTop ?? 0 }),
      );
    } else if (href.startsWith('/')) {
      this.replaceLink(link, 'qt-help-guide-page-link', () => this.navigated.emit(href));
    } else {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
  }

  /** A button, so nothing the browser does with a link can happen. */
  private replaceLink(link: HTMLAnchorElement, className: string, act: () => void): void {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.append(...link.childNodes);
    button.addEventListener('click', act);
    link.replaceWith(button);
  }

  private clearEmbeds(): void {
    for (const undo of this.undoEmbeds) undo();
    this.undoEmbeds = [];
  }
}
