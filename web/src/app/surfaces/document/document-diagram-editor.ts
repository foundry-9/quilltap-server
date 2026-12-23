import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, input, output, signal, viewChild } from '@angular/core';

import { DiagramFile } from './diagrams/diagram-fence';

/** How long typing must pause before the drawing catches up with the source. */
export const DIAGRAM_REDRAW_DELAY_MS = 600;

/**
 * Document Mode's editor for a diagram file: the drawing above, the source
 * below in a plain text area, which keeps only LF: the first edit of a CRLF file
 * writes it back with LF.
 * The port of `DocumentDiagramEditor` (`components/chat/DocumentDiagramEditor.tsx`).
 *
 * The drawing follows the source a moment after typing stops, so a half-typed
 * line does not flash the "could not be drawn" note at every key. It is drawn
 * in the Clean style: a file has no authoring character to take one from. A
 * change from outside arrives as new `content` and redraws.
 */
@Component({
  selector: 'qt-document-diagram-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DiagramFile],
  host: { class: 'qt-doc-diagram-editor' },
  template: `
    <div class="qt-doc-diagram-drawing" role="region" aria-label="Diagram drawing">
      @if (blank()) {
        <div class="qt-diagram-file-status">A blank sheet. Write the diagram's source below and the drawing appears here.</div>
      } @else {
        @defer (on immediate) {
          <qt-diagram-file [path]="filePath()" [source]="drawnSource()" diagramStyle="clean" />
        } @loading {
          <div class="qt-diagram-file-status qt-diagram-file-status--loading">Unrolling the diagram…</div>
        }
      }
    </div>
    <div #scroller class="qt-doc-diagram-source" (scroll)="scrolled.emit()">
      <textarea
        #source
        aria-label="Diagram source"
        class="qt-doc-diagram-source-input"
        spellcheck="false"
        [value]="content()"
        (input)="contentChanged.emit(source.value)"
      ></textarea>
    </div>
  `,
})
export class DocumentDiagramEditor {
  /** The file's path; its extension picks the engine. */
  readonly filePath = input.required<string>();
  readonly content = input.required<string>();

  readonly contentChanged = output<string>();
  readonly scrolled = output<void>();

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  /** The source the drawing shows; null until it has first been set. */
  private readonly settled = signal<string | null>(null);
  protected readonly drawnSource = computed(() => this.settled() ?? this.content());
  protected readonly blank = computed(() => this.drawnSource().trim() === '');

  constructor() {
    effect((onCleanup) => {
      const content = this.content();
      const settled = this.settled();
      if (settled === null) {
        this.settled.set(content);
        return;
      }
      if (content === settled) return;
      const timer = setTimeout(() => this.settled.set(content), DIAGRAM_REDRAW_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** The element that scrolls, for the pane that keeps its place. */
  scrollElement(): HTMLElement {
    return this.scroller().nativeElement;
  }
}
