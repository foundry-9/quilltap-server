import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { LinePosition } from '@/lib/editor/lexical/plugins/document-change-tracker';

/**
 * The margin of the Document Mode editor: a bar beside each block changed
 * since the last save, and an eye where a character's `doc_focus` last
 * pointed. The port of `DocumentGutter` (`components/chat/DocumentGutter.tsx`).
 */
@Component({
  selector: 'qt-document-gutter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-doc-gutter', '[style.height.px]': 'totalHeight()' },
  template: `
    @for (mark of marks(); track mark.index) {
      <div class="qt-doc-gutter-change" [style.top.px]="mark.top" [style.height.px]="mark.height"></div>
    }
    @if (attentionTop() !== null) {
      <div class="qt-doc-gutter-eye" [style.top.px]="attentionTop()" aria-label="AI attention">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" />
          <circle cx="8" cy="8" r="2" />
        </svg>
      </div>
    }
  `,
})
export class DocumentGutter {
  readonly changedLines = input.required<ReadonlySet<number>>();
  /** Pixels from the content's top to the eye; null when there is none. */
  readonly attentionTop = input.required<number | null>();
  readonly linePositions = input.required<readonly LinePosition[]>();
  /** The content's height, which the margin matches. */
  readonly totalHeight = input.required<number>();

  protected readonly marks = computed(() => this.linePositions().filter((position) => this.changedLines().has(position.index)));
}
