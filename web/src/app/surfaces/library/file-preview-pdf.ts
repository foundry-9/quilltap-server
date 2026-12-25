import { ChangeDetectionStrategy, Component, ElementRef, Injector, afterNextRender, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

import { getErrorMessage } from '@/lib/error-utils';
import { fetchFileBytes } from '@/lib/library/file-bytes';
import type { FileInfo } from '@/lib/library/preview-file';

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.0;
const SCALE_STEP = 0.25;

/**
 * A PDF, a page at a time, drawn with pdf.js. It opens fitted to the width, and
 * steps and zooms from there.
 */
@Component({
  selector: 'qt-file-preview-pdf',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (failed()) {
      <div class="flex flex-col items-center justify-center w-full h-full min-h-[400px] text-center qt-text-secondary">
        <div class="text-4xl mb-2">📄</div>
        <p>Failed to load PDF. Try downloading instead.</p>
        <a [href]="fileUrl()" [attr.download]="file().originalFilename || file().filename" class="qt-button qt-button-primary mt-4 inline-block">Download PDF</a>
      </div>
    } @else {
      <div #frame class="flex flex-col items-center w-full h-full min-h-[400px]">
        @if (pdf(); as open) {
          <div class="flex items-center gap-4 mb-4 p-2 qt-bg-muted rounded">
            <div class="flex items-center gap-2">
              <button #back type="button" class="qt-button qt-button-secondary px-2 py-1 disabled:opacity-50" aria-label="Previous page" [disabled]="page() <= 1" (click)="turn(-1, back, onward)">←</button>
              <span class="text-sm qt-text-secondary min-w-[80px] text-center">{{ page() }} / {{ open.numPages }}</span>
              <button #onward type="button" class="qt-button qt-button-secondary px-2 py-1 disabled:opacity-50" aria-label="Next page" [disabled]="page() >= open.numPages" (click)="turn(1, onward, back)">→</button>
            </div>
            <div class="flex items-center gap-2 border-l qt-border-default pl-4">
              <button #smaller type="button" class="qt-button qt-button-secondary px-2 py-1 disabled:opacity-50" aria-label="Zoom out" [disabled]="scale() <= 0.5" (click)="zoom(-1, smaller, larger)">-</button>
              <span class="text-sm qt-text-secondary min-w-[50px] text-center">{{ percent() }}%</span>
              <button #larger type="button" class="qt-button qt-button-secondary px-2 py-1 disabled:opacity-50" aria-label="Zoom in" [disabled]="scale() >= 3" (click)="zoom(1, larger, smaller)">+</button>
            </div>
            <a [href]="fileUrl()" [attr.download]="file().originalFilename || file().filename" class="qt-button qt-button-secondary px-2 py-1 ml-auto">Download</a>
          </div>
          <div class="flex-1 overflow-auto flex justify-center"><canvas #canvas class="qt-shadow-lg"></canvas></div>
        } @else {
          <div class="flex items-center justify-center h-full"><div class="animate-pulse qt-text-secondary">Loading PDF...</div></div>
        }
      </div>
    }
  `,
})
export class FilePreviewPdf {
  readonly file = input.required<FileInfo>();
  readonly fileUrl = input.required<string>();

  protected readonly pdf = signal<PDFDocumentProxy | null>(null);
  protected readonly failed = signal(false);
  protected readonly page = signal(1);
  protected readonly scale = signal(1);
  protected readonly percent = () => Math.round(this.scale() * 100);

  private readonly frame = viewChild<ElementRef<HTMLElement>>('frame');
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly injector = inject(Injector);
  private drawing: RenderTask | null = null;

  constructor() {
    effect((onCleanup) => {
      const url = this.fileUrl();
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      this.pdf.set(null);
      this.failed.set(false);
      this.page.set(1);
      void this.open(url).then(
        (pdf) => {
          if (cancelled) void pdf.loadingTask.destroy();
          else this.pdf.set(pdf);
        },
        (error: unknown) => {
          if (cancelled) return;
          console.warn('[FilePreviewPdf] Failed to load PDF', { fileId: untracked(this.file).id, error: getErrorMessage(error) });
          this.failed.set(true);
        },
      );
    });

    // Fit the first page to the width once the document is open.
    effect(() => {
      const pdf = this.pdf();
      const frame = untracked(this.frame)?.nativeElement;
      if (!pdf || !frame) return;
      pdf.getPage(1).then(
        (first) => {
          const room = frame.clientWidth - 40;
          this.scale.set(Math.min(room / first.getViewport({ scale: 1 }).width, 2));
        },
        () => {
          // The page keeps its own size.
        },
      );
    });

    // pdf.js refuses a second render on a canvas that is still drawing, and
    // resizing the canvas clears it under the first, so a redraw cancels and
    // waits out the one in flight.
    effect((onCleanup) => {
      const pdf = this.pdf();
      const canvas = this.canvas()?.nativeElement;
      const page = this.page();
      const scale = this.scale();
      if (!pdf || !canvas) return;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
        this.drawing?.cancel();
      });
      void this.draw(pdf, canvas, page, scale, () => cancelled);
    });
  }

  protected turn(step: 1 | -1, pressed: HTMLButtonElement, opposite: HTMLButtonElement): void {
    this.page.update((page) => page + step);
    this.keepFocus(pressed, opposite);
  }

  protected zoom(direction: 1 | -1, pressed: HTMLButtonElement, opposite: HTMLButtonElement): void {
    this.scale.update((scale) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale + direction * SCALE_STEP)));
    this.keepFocus(pressed, opposite);
  }

  /**
   * A button that reaches its limit is disabled, and a disabled button loses
   * the focus, and with it Escape: its opposite, which has just come on, takes it.
   */
  private keepFocus(pressed: HTMLButtonElement, opposite: HTMLButtonElement): void {
    afterNextRender(
      () => {
        if (pressed.disabled) opposite.focus();
      },
      { injector: this.injector },
    );
  }

  private async open(url: string): Promise<PDFDocumentProxy> {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
    return pdfjs.getDocument({ data: await fetchFileBytes(url) }).promise;
  }

  private async draw(pdf: PDFDocumentProxy, canvas: HTMLCanvasElement, number: number, scale: number, cancelled: () => boolean): Promise<void> {
    try {
      const before = this.drawing;
      if (before) {
        before.cancel();
        await before.promise.catch(() => {
          // Cancelled on purpose.
        });
      }
      const page = await pdf.getPage(number);
      if (cancelled()) return;
      const viewport = page.getViewport({ scale });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      const canvasContext = canvas.getContext('2d');
      if (!canvasContext) throw new Error('Could not get canvas context');
      const task = page.render({ canvas, canvasContext, viewport });
      this.drawing = task;
      try {
        await task.promise;
      } finally {
        if (this.drawing === task) this.drawing = null;
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'RenderingCancelledException') return;
      console.warn('[FilePreviewPdf] Failed to render page', { fileId: this.file().id, page: number, error: getErrorMessage(error) });
    }
  }
}
