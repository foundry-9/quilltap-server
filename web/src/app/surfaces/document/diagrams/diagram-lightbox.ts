import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { copyPngBlobToClipboard } from '@/lib/clipboard-utils';
import { getErrorMessage } from '@/lib/error-utils';
import { CLICK_SLOP, diagramFilename, pngFailureMessage } from '@/lib/ui/diagrams/drawing';
import { PNG_EXPORT_SCALE, diagramToPngBlob, safeExportScale } from '@/lib/ui/diagrams/export-png';
import {
  ZOOM_STEP,
  centeredView,
  fitView,
  naturalSvgSize,
  wheelZoomFactor,
  zoomTo,
  type Size,
  type View,
} from '@/lib/ui/diagrams/lightbox-geometry';

import { Icon } from '../../../ui/icon';
import { ShareService } from '../../../ui/share';
import { ToastService } from '../../../ui/toast.service';
import { DiagramMarkup } from './diagram-markup';

// The Transparent choice lasts for the page's life, so a run of copies keeps it.
let rememberedTransparent = false;

interface GestureLikeEvent extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

interface Press {
  x: number;
  y: number;
  moved: boolean;
  onBackdrop: boolean;
}

/**
 * One diagram, full-window, to be examined and exported: the port of
 * `DiagramLightbox` (`components/chat/diagrams/DiagramLightbox.tsx`). Opened
 * only by `DiagramLightboxes`.
 *
 * The wheel, a trackpad pinch and a two-finger touch pinch zoom about the
 * point under the pointer; a drag pans. **Fit** shows the whole drawing and is
 * where the lightbox opens; **100%** shows it at its natural size. While Fit
 * is in force a window resize fits it again. The drawing is scaled by sizing
 * it, not by a CSS transform, so the vector stays sharp at every zoom.
 *
 * The keys are read on the window in the capture phase, so Escape closes this
 * before anything behind it can act on the key.
 */
@Component({
  selector: 'qt-diagram-lightbox',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DiagramMarkup, Icon],
  host: { class: 'contents' },
  template: `
    <div #dialog class="qt-diagram-lightbox" role="dialog" aria-modal="true" [attr.aria-label]="label()" tabindex="-1" data-qt-window-layer="">
      <div class="qt-diagram-lightbox-bar" role="toolbar" aria-label="Diagram view">
        <div class="qt-diagram-lightbox-group">
          <button type="button" class="qt-diagram-lightbox-button" title="Zoom out (−)" aria-label="Zoom out" (click)="zoomBy(1 / zoomStep)">
            <qt-icon name="zoom-out" class="w-4 h-4" />
          </button>
          <span class="qt-diagram-lightbox-zoom" aria-live="polite" [attr.aria-label]="'Zoom ' + percent() + '%'">{{ percent() }}%</span>
          <button type="button" class="qt-diagram-lightbox-button" title="Zoom in (+)" aria-label="Zoom in" (click)="zoomBy(zoomStep)">
            <qt-icon name="zoom-in" class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="qt-diagram-lightbox-button"
            title="Fit the whole drawing to the window"
            [attr.aria-pressed]="fitted()"
            (click)="fit()"
          >
            <qt-icon name="compress" class="w-4 h-4" />
            <span>Fit</span>
          </button>
          <button type="button" class="qt-diagram-lightbox-button" title="Natural size (0)" [attr.aria-pressed]="atNaturalSize()" (click)="actualSize()">
            <span>100%</span>
          </button>
        </div>
        <div class="qt-diagram-lightbox-group">
          <label class="qt-diagram-lightbox-check" title="Copy without a background">
            <input type="checkbox" [checked]="transparent()" (change)="setTransparent($event)" />
            <span>Transparent</span>
          </label>
          <button
            type="button"
            class="qt-diagram-lightbox-button"
            [disabled]="copyState() === 'working'"
            [title]="'Copy as a PNG at ' + exportScale + '× resolution'"
            (click)="copyPng()"
          >
            <qt-icon [name]="copyState() === 'copied' ? 'check' : 'image'" class="w-4 h-4" />
            <span>{{ copyState() === 'copied' ? 'Copied' : copyState() === 'working' ? 'Copying…' : 'Copy PNG' }}</span>
          </button>
          @if (share.canShareFile('diagram.png', 'image/png')) {
            <button
              #shareButton
              type="button"
              class="qt-diagram-lightbox-button"
              [title]="'Share as a PNG at ' + exportScale + '× resolution'"
              (click)="sharePng(shareButton)"
            >
              <qt-icon name="share" class="w-4 h-4" />
              <span>Share PNG</span>
            </button>
          }
          <button type="button" class="qt-diagram-lightbox-button" title="Close (Esc)" aria-label="Close" (click)="closed.emit()">
            <qt-icon name="close" class="w-4 h-4" />
          </button>
        </div>
      </div>
      <div
        #viewport
        class="qt-diagram-lightbox-viewport"
        (pointerdown)="onPointerDown($event)"
        (pointermove)="onPointerMove($event)"
        (pointerup)="onPointerUp($event)"
        (pointercancel)="onPointerUp($event)"
        (dblclick)="onDoubleClick($event)"
      >
        <div
          #sheet
          class="qt-diagram-lightbox-sheet"
          [attr.data-transparent]="transparent() ? 'true' : null"
          [qtDiagramMarkup]="svg()"
          [style.visibility]="natural() ? null : 'hidden'"
          [style.left.px]="natural() ? view().x : null"
          [style.top.px]="natural() ? view().y : null"
          [style.width.px]="sheetWidth()"
          [style.height.px]="sheetHeight()"
        ></div>
      </div>
      <p class="qt-diagram-lightbox-hint">Wheel or pinch to zoom · drag to pan · Esc to return</p>
    </div>
  `,
})
export class DiagramLightbox {
  /** The drawn diagram's markup, exactly as shown on the page. */
  readonly svg = input.required<string>();
  /** What the dialog announces itself as. */
  readonly label = input.required<string>();
  readonly closed = output<void>();

  protected readonly share = inject(ShareService);
  private readonly toasts = inject(ToastService);

  private readonly dialog = viewChild.required<ElementRef<HTMLElement>>('dialog');
  private readonly viewport = viewChild.required<ElementRef<HTMLElement>>('viewport');
  private readonly sheet = viewChild.required<ElementRef<HTMLElement>>('sheet');

  protected readonly zoomStep = ZOOM_STEP;
  protected readonly exportScale = PNG_EXPORT_SCALE;

  protected readonly natural = signal<Size | null>(null);
  protected readonly view = signal<View>({ scale: 1, x: 0, y: 0 });
  protected readonly fitted = signal(true);
  protected readonly transparent = signal(rememberedTransparent);
  protected readonly copyState = signal<'idle' | 'working' | 'copied'>('idle');

  protected readonly percent = computed(() => Math.round(this.view().scale * 100));
  protected readonly atNaturalSize = computed(() => !this.fitted() && Math.abs(this.view().scale - 1) < 0.005);
  protected readonly sheetWidth = computed(() => (this.natural() ? this.natural()!.width * this.view().scale : null));
  protected readonly sheetHeight = computed(() => (this.natural() ? this.natural()!.height * this.view().scale : null));

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private press: Press | null = null;

  constructor() {
    afterNextRender(() => {
      this.measure();
      this.dialog().nativeElement.focus({ preventScroll: true });
      this.listenToGestures();
    });

    // Fit follows the window while it is in force.
    effect((onCleanup) => {
      if (!this.fitted()) return;
      const onResize = () => this.fit();
      window.addEventListener('resize', onResize);
      onCleanup(() => window.removeEventListener('resize', onResize));
    });

    const onKey = (event: KeyboardEvent) => this.onKey(event);
    window.addEventListener('keydown', onKey, true);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey, true));
  }

  /** The drawing is in the sheet: learn its size and open at Fit. */
  private measure(): void {
    const drawing = this.sheet().nativeElement.querySelector('svg');
    if (!drawing) return;
    const size = naturalSvgSize(drawing);
    // Without a viewBox, resizing an SVG grows its canvas, not its drawing
    // (svg2roughjs's sketches carry only width and height).
    if (!drawing.getAttribute('viewBox')) drawing.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
    Object.assign(drawing.style, { width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', display: 'block' });
    this.natural.set(size);
    this.applyView(fitView(size, this.viewportSize()), true);
  }

  private viewportSize(): Size {
    const element = this.viewport().nativeElement;
    return { width: element.clientWidth, height: element.clientHeight };
  }

  private applyView(next: View, stillFitted = false): void {
    this.view.set(next);
    this.fitted.set(stillFitted);
  }

  protected fit(): void {
    const size = this.natural();
    if (size) this.applyView(fitView(size, this.viewportSize()), true);
  }

  protected actualSize(): void {
    const size = this.natural();
    if (size) this.applyView(centeredView(size, this.viewportSize(), 1));
  }

  /** Zoom by `factor` about a viewport point (default: the middle). */
  protected zoomBy(factor: number, focus?: { x: number; y: number }): void {
    const vp = this.viewportSize();
    const current = this.view();
    this.applyView(zoomTo(current, current.scale * factor, focus ?? { x: vp.width / 2, y: vp.height / 2 }));
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closed.emit();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select')) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      this.zoomBy(ZOOM_STEP);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      this.zoomBy(1 / ZOOM_STEP);
    } else if (event.key === '0') {
      event.preventDefault();
      this.actualSize();
    } else if (event.key === 'Tab') {
      this.keepFocusInside(event);
    }
  }

  private keepFocusInside(event: KeyboardEvent): void {
    const dialog = this.dialog().nativeElement;
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button, input, [tabindex]:not([tabindex="-1"])')].filter(
      (element) => !element.hasAttribute('disabled'),
    );
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /** The wheel and Safari's trackpad gestures: not passive, so the page behind does not scroll. */
  private listenToGestures(): void {
    const viewport = this.viewport().nativeElement;
    const local = (clientX: number, clientY: number) => {
      const rect = viewport.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };
    viewport.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        this.zoomBy(wheelZoomFactor(event.deltaY, event.deltaMode, event.ctrlKey), local(event.clientX, event.clientY));
      },
      { passive: false },
    );
    let startScale = 1;
    const onStart = (event: Event) => {
      event.preventDefault();
      startScale = this.view().scale;
    };
    viewport.addEventListener('gesturestart', onStart);
    viewport.addEventListener('gestureend', onStart);
    viewport.addEventListener('gesturechange', (event) => {
      event.preventDefault();
      const gesture = event as GestureLikeEvent;
      this.applyView(zoomTo(this.view(), startScale * gesture.scale, local(gesture.clientX, gesture.clientY)));
    });
  }

  // Drag to pan; two fingers to pinch.

  protected onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const viewport = this.viewport().nativeElement;
    viewport.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (this.pointers.size === 1) {
      this.press = { x: event.clientX, y: event.clientY, moved: false, onBackdrop: event.target === viewport };
    } else if (this.press) {
      this.press.moved = true;
    }
  }

  protected onPointerMove(event: PointerEvent): void {
    const previous = this.pointers.get(event.pointerId);
    if (!previous) return;
    const rect = this.viewport().nativeElement.getBoundingClientRect();
    const others = [...this.pointers.entries()].filter(([id]) => id !== event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (this.press && Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y) > CLICK_SLOP) {
      this.press.moved = true;
    }

    const current = this.view();
    if (others.length === 0) {
      this.applyView({ ...current, x: current.x + event.clientX - previous.x, y: current.y + event.clientY - previous.y });
      return;
    }
    // Pinch: scale by the change in finger spread, about their midpoint, and
    // follow the midpoint as it travels.
    const [, other] = others[0];
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
    if (before < 1) return;
    const midBefore = { x: (previous.x + other.x) / 2 - rect.left, y: (previous.y + other.y) / 2 - rect.top };
    const midAfter = { x: (event.clientX + other.x) / 2 - rect.left, y: (event.clientY + other.y) / 2 - rect.top };
    const zoomed = zoomTo(current, current.scale * (after / before), midBefore);
    this.applyView({ ...zoomed, x: zoomed.x + midAfter.x - midBefore.x, y: zoomed.y + midAfter.y - midBefore.y });
  }

  protected onPointerUp(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    if (this.pointers.size > 0) return;
    const wasClick = this.press && !this.press.moved && this.press.onBackdrop;
    this.press = null;
    if (wasClick && event.type === 'pointerup') this.closed.emit();
  }

  protected onDoubleClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) return;
    if (this.fitted()) this.actualSize();
    else this.fit();
  }

  protected setTransparent(event: Event): void {
    rememberedTransparent = (event.target as HTMLInputElement).checked;
    this.transparent.set(rememberedTransparent);
  }

  /** Start drawing the diagram to a PNG, as Copy and Share both want it. */
  private renderPng(): { png: Promise<Blob>; scale: number } | null {
    const sheet = this.sheet().nativeElement;
    const live = sheet.querySelector('svg');
    if (!live) return null;
    const background =
      getComputedStyle(sheet).getPropertyValue('--qt-diagram-bg').trim() ||
      getComputedStyle(this.dialog().nativeElement).getPropertyValue('--color-card').trim() ||
      '#ffffff';
    const scale = safeExportScale(this.natural() ?? naturalSvgSize(live), PNG_EXPORT_SCALE);
    return { png: diagramToPngBlob(live, { transparent: this.transparent(), background, scale }), scale };
  }

  protected sharePng(source: Element): void {
    const rendered = this.renderPng();
    if (!rendered) return;
    void this.share.shareBlob(
      {
        blob: rendered.png,
        filename: diagramFilename(this.label()),
        mimeType: 'image/png',
        // The same drawing with the same background is the same picture.
        retryKey: `${this.transparent()}:${this.svg()}`,
      },
      source,
    );
  }

  protected copyPng(): void {
    if (this.copyState() === 'working') return;
    const rendered = this.renderPng();
    if (!rendered) return;
    this.copyState.set('working');
    const { png, scale } = rendered;

    // Started now, inside the click: the clipboard is claimed before the
    // drawing is painted (see copyPngBlobToClipboard).
    copyPngBlobToClipboard(png).then(
      () => {
        this.copyState.set('copied');
        if (scale < PNG_EXPORT_SCALE) {
          this.toasts.info(`A large drawing — copied at ${scale.toFixed(1)}× rather than ${PNG_EXPORT_SCALE}×.`);
        }
        setTimeout(() => this.copyState.update((state) => (state === 'copied' ? 'idle' : state)), 2000);
      },
      (error: unknown) => {
        console.error('Failed to copy diagram as PNG', { error: getErrorMessage(error) });
        this.toasts.error(pngFailureMessage(error));
        this.copyState.set('idle');
      },
    );
  }
}
