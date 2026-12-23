import { ChangeDetectionStrategy, Component, ElementRef, effect, input, viewChild } from '@angular/core';

import { sanitizeDocxNodes } from '@/lib/library/sanitize-docx';

/**
 * A `.docx` read-only, from the server's HTML rendering of it: the port of
 * `FilePreviewDocx`. The HTML is sanitised here before any of it is placed.
 */
@Component({
  selector: 'qt-file-preview-docx',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (loading()) {
      <div class="animate-pulse qt-text-secondary p-6">Unfolding the document…</div>
    } @else if (error(); as message) {
      <div class="qt-text-destructive p-6">{{ message }}</div>
    } @else {
      <div class="w-full overflow-y-auto max-h-[70cqh] p-4"><div #page class="qt-markdown"></div></div>
    }
  `,
})
export class FilePreviewDocx {
  /** The rendered HTML, unsanitised; null while loading. */
  readonly html = input.required<string | null>();
  readonly loading = input(false);
  readonly error = input<string | null>(null);

  private readonly page = viewChild<ElementRef<HTMLElement>>('page');

  constructor() {
    effect(() => {
      const page = this.page()?.nativeElement;
      const html = this.html();
      page?.replaceChildren(...(html ? [sanitizeDocxNodes(html)] : []));
    });
  }
}
