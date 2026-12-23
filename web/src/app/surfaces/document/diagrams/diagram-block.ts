import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { DiagramEngine, DiagramStyle } from '@/lib/markdown/diagrams';
import { DIAGRAM_BLOT_NOTE, DIAGRAM_ENGINE_NAMES, diagramCacheKey, diagramKind, diagramRenderCache } from '@/lib/ui/diagrams/drawing';
import { renderGraphviz } from '@/lib/ui/diagrams/render-graphviz';
import { renderMermaid } from '@/lib/ui/diagrams/render-mermaid';
import { renderSvg } from '@/lib/ui/diagrams/render-svg';
import type { RenderedDiagram } from '@/lib/ui/diagrams/types';

import { ThemeService } from '../../../theme/theme.service';
import { copyToClipboard } from '../../../ui/copy-to-clipboard';
import { Icon } from '../../../ui/icon';
import { CodeBlockWithCopy } from './code-block-with-copy';
import { DiagramLightboxes } from './diagram-lightboxes';
import { DiagramMarkup } from './diagram-markup';

/** What the last render this block finished came to, and what it was for. */
type RenderResult = { key: string; svg: string } | { key: string; error: string };

const RENDERERS: Record<
  DiagramEngine,
  (source: string, options: { style: DiagramStyle; host: Element }) => Promise<RenderedDiagram>
> = {
  mermaid: renderMermaid,
  graphviz: renderGraphviz,
  svg: (source) => renderSvg(source),
};

/**
 * A closed diagram fence, drawn: the port of `DiagramBlock`
 * (`components/chat/diagrams/DiagramBlock.tsx`). It picks the renderer for the
 * engine, shows a fixed-height placeholder while it works, swaps in the SVG
 * and adds the toolbar (view source, enlarge, copy source, copy SVG, download
 * SVG). Clicking the drawing opens it in the lightbox. A fence that cannot be
 * drawn degrades to the ordinary code block under a one-line note.
 *
 * Drawn only through the door, `diagram-fence.ts`.
 */
@Component({
  selector: 'qt-diagram-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CodeBlockWithCopy, DiagramMarkup, Icon],
  host: { class: 'contents' },
  template: `
    @if (streaming()) {
      <qt-code-block-with-copy [code]="source()" [language]="language()" />
    } @else if (errorMessage(); as message) {
      <div class="qt-diagram-error" [attr.data-diagram-engine]="engine()">
        <p class="qt-diagram-error-note" [title]="message">{{ blotNote }}</p>
        <details class="qt-diagram-error-details">
          <summary>What the {{ engineName() }} engine said</summary>
          <pre>{{ message }}</pre>
        </details>
        <qt-code-block-with-copy [code]="source()" [language]="language()" />
      </div>
    } @else {
      <div class="qt-diagram" [attr.data-diagram-engine]="engine()" [attr.data-diagram-style]="engine() === 'svg' ? null : diagramStyle()">
        @if (svg(); as drawn) {
          <div class="qt-diagram-toolbar" role="toolbar" aria-label="Diagram actions">
            <button
              type="button"
              class="qt-diagram-toolbar-button"
              [attr.aria-pressed]="showSource()"
              [title]="showSource() ? 'Hide source' : 'View source'"
              (click)="showSource.set(!showSource())"
            >
              <qt-icon name="code" class="w-3.5 h-3.5" />
              <span>{{ showSource() ? 'Hide source' : 'View source' }}</span>
            </button>
            <button type="button" class="qt-diagram-toolbar-button" title="Enlarge — zoom, and copy as PNG" (click)="open()">
              <qt-icon name="expand" class="w-3.5 h-3.5" />
              <span>Enlarge</span>
            </button>
            <button type="button" class="qt-diagram-toolbar-button" title="Copy source" (click)="sourceCopy.copy(source())">
              <qt-icon [name]="sourceCopy.copied() ? 'check' : 'copy'" class="w-3.5 h-3.5" />
              <span>{{ sourceCopy.copied() ? 'Copied' : 'Copy source' }}</span>
            </button>
            <button type="button" class="qt-diagram-toolbar-button" title="Copy SVG" (click)="svgCopy.copy(drawn)">
              <qt-icon [name]="svgCopy.copied() ? 'check' : 'copy'" class="w-3.5 h-3.5" />
              <span>{{ svgCopy.copied() ? 'Copied' : 'Copy SVG' }}</span>
            </button>
            <button type="button" class="qt-diagram-toolbar-button" title="Download SVG" (click)="download(drawn)">
              <qt-icon name="download" class="w-3.5 h-3.5" />
              <span>Download SVG</span>
            </button>
          </div>
          <div
            #canvas
            class="qt-diagram-canvas"
            role="button"
            tabindex="0"
            [attr.aria-label]="kind() + ' — open to zoom and copy'"
            title="Click to enlarge"
            [qtDiagramMarkup]="drawn"
            (click)="onCanvasClick()"
            (keydown.enter)="onCanvasKey($event)"
            (keydown.space)="onCanvasKey($event)"
          ></div>
        } @else {
          <div class="qt-diagram-placeholder" role="status" aria-live="polite">Sketching the diagram…</div>
        }
        @if (showSource()) {
          <qt-code-block-with-copy [code]="source()" [language]="language()" />
        }
        <!-- Scratch space a renderer may lay a drawing out in (offscreen). Nothing else is ever put here. -->
        <div #stage class="qt-diagram-stage" aria-hidden="true"></div>
      </div>
    }
  `,
})
export class DiagramBlock {
  readonly engine = input.required<DiagramEngine>();
  /** The fence's language as written (`mermaid`, `dot`, `graphviz`, `svg`). */
  readonly language = input.required<string>();
  /** The diagram's source: the fence's contents. */
  readonly source = input.required<string>();
  /** The authoring character's style (Mermaid and Graphviz only). */
  readonly diagramStyle = input.required<DiagramStyle>();
  /** The text is still streaming: a half-received fence is shown as code until it ends. */
  readonly streaming = input(false);

  protected readonly blotNote = DIAGRAM_BLOT_NOTE;
  protected readonly showSource = signal(false);
  protected readonly sourceCopy = copyToClipboard();
  protected readonly svgCopy = copyToClipboard();
  protected readonly kind = computed(() => diagramKind(this.engine()));
  protected readonly engineName = computed(() => DIAGRAM_ENGINE_NAMES[this.engine()]);

  private readonly theme = inject(ThemeService);
  private readonly lightboxes = inject(DiagramLightboxes);
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');

  private readonly cacheKey = computed(() => {
    const themeKey = `${this.theme.activeThemeId() ?? 'default'}|${this.theme.resolvedColorMode()}|${this.theme.themeRevision()}`;
    return diagramCacheKey(this.engine(), this.diagramStyle(), themeKey, this.source());
  });
  private readonly result = signal<RenderResult | null>(null);

  // A drawing already in the cache shows at once (a row mounted again).
  // Otherwise the last finished render is shown: for an older key that is the
  // previous drawing, which stays up while a new one (a theme change) is under
  // way, so the row does not collapse to the placeholder and back.
  private readonly cached = computed(() => diagramRenderCache.get(this.cacheKey()) ?? null);
  protected readonly errorMessage = computed(() => {
    const result = this.result();
    return !this.cached() && result && result.key === this.cacheKey() && 'error' in result ? result.error : null;
  });
  protected readonly svg = computed(() => {
    const result = this.result();
    return this.cached() ?? (result && 'svg' in result ? result.svg : null);
  });

  constructor() {
    effect((onCleanup) => {
      const key = this.cacheKey();
      const engine = this.engine();
      const source = this.source();
      const style = this.diagramStyle();
      if (this.streaming() || diagramRenderCache.peek(key)) return;

      let cancelled = false;
      // One frame's grace: on a theme switch the new tokens land in the page's
      // CSS a moment after the theme changes, and the palette is read live.
      const frame = requestAnimationFrame(() => {
        // The stage is not drawn under an error; a new source draws a fresh one.
        const host = this.stage()?.nativeElement;
        if (!host) return;
        RENDERERS[engine](source, { style, host }).then(
          ({ svg }) => {
            diagramRenderCache.set(key, svg);
            if (!cancelled) this.result.set({ key, svg });
          },
          (error: unknown) => {
            const message = getErrorMessage(error);
            console.warn('[diagrams] Diagram could not be drawn', { engine, error: message });
            if (!cancelled) this.result.set({ key, error: message });
          },
        );
      });
      onCleanup(() => {
        cancelled = true;
        cancelAnimationFrame(frame);
      });
    });
  }

  protected open(): void {
    const svg = this.svg();
    const trigger = this.canvas()?.nativeElement;
    if (!svg || !trigger) return;
    this.lightboxes.open({ svg, label: `${this.kind()}, enlarged`, trigger });
  }

  protected onCanvasClick(): void {
    // A drag across a label to copy its words is not a request to enlarge.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim() !== '') return;
    this.open();
  }

  protected onCanvasKey(event: Event): void {
    event.preventDefault();
    this.open();
  }

  protected download(svg: string): void {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${this.engine()}-diagram.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
