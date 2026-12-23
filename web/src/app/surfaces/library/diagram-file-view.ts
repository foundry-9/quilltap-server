import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, viewChild } from '@angular/core';

import { DIAGRAM_FILE_DRAWER } from './doors';

/**
 * A diagram file (`.svg`, `.mmd`, `.dot`) read-only: the port of
 * `DiagramFileView` (`components/files/FilePreview/DiagramFileView.tsx`). The
 * drawing is `DIAGRAM_FILE_DRAWER`'s (`surfaces/document/diagrams/`), in the
 * Clean style: a file has no authoring character to take a style from.
 */
@Component({
  selector: 'qt-diagram-file-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (loading()) {
      <div class="qt-diagram-file-status qt-diagram-file-status--loading">Unrolling the diagram…</div>
    } @else if (error(); as message) {
      <div class="qt-diagram-file-status qt-text-destructive" role="alert">{{ message }}</div>
    } @else if (blank()) {
      <div class="qt-diagram-file-status">This diagram is a blank sheet as yet.</div>
    } @else {
      <div #sheet class="qt-diagram-file-view"></div>
    }
  `,
})
export class DiagramFileView {
  /** The file's path or name; its extension picks the engine. */
  readonly path = input.required<string>();
  /** The file's source text, once loaded. */
  readonly content = input.required<string | null>();
  readonly loading = input(false);
  readonly error = input<string | null>(null);

  protected readonly blank = computed(() => (this.content() ?? '').trim() === '');
  private readonly sheet = viewChild<ElementRef<HTMLElement>>('sheet');

  constructor() {
    const draw = inject(DIAGRAM_FILE_DRAWER);
    effect((onCleanup) => {
      const host = this.sheet()?.nativeElement;
      const source = this.content();
      if (!draw || !host || source === null) return;
      onCleanup(draw(host, { path: this.path(), source, style: 'clean' }));
    });
  }
}
