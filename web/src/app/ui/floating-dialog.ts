import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  Injector,
  afterRenderEffect,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  output,
  runInInjectionContext,
  untracked,
  viewChild,
  type WritableSignal,
} from '@angular/core';

import { floatingLayerProps } from '@/lib/ui/floating-layer';

import { DialogFocus, mintDialogId } from './dialog-focus';
import { WindowDialogScope, windowContainer } from './dialog-layer';
import { Icon } from './icon';
import { persistentState, type PersistentStateCodec } from './persistent-state';

export interface DialogGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_GEOMETRY: DialogGeometry = {
  x: -1, // -1 means "center on first render"
  y: -1,
  width: 420,
  height: 520,
};

/** The stored geometry is JSON; anything that is not an object is ignored. */
const GEOMETRY_CODEC: PersistentStateCodec<Partial<DialogGeometry>> = {
  parse: (raw) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed !== null && typeof parsed === 'object' ? (parsed as Partial<DialogGeometry>) : undefined;
    } catch {
      return undefined;
    }
  },
  serialize: (value) => JSON.stringify(value),
};

function constrainToViewport(geo: DialogGeometry, minW: number, minH: number): DialogGeometry {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(minW, Math.min(geo.width, vw - 20));
  const h = Math.max(minH, Math.min(geo.height, vh - 20));
  let x = geo.x;
  let y = geo.y;

  // Center if -1
  if (x < 0) x = Math.max(10, (vw - w) / 2);
  if (y < 0) y = Math.max(10, (vh - h) / 2);

  // Constrain
  x = Math.max(0, Math.min(x, vw - 40));
  y = Math.max(0, Math.min(y, vh - 40));

  return { x, y, width: w, height: h };
}

/** Marks extra controls for the header, before the close button: `<ng-container qtFloatingDialogActions>`. */
@Directive({ selector: '[qtFloatingDialogActions]' })
export class FloatingDialogActions {}

/**
 * Focus for a dialog that is not modal: in on open and back to the opener on
 * close, as `qtDialogFocus` does, but Tab is left alone, since the page behind
 * stays usable.
 */
@Directive({ selector: '[qtFloatingDialogFocus]' })
export class FloatingDialogFocus extends DialogFocus {
  protected override onKeydown(): void {
    // No Tab trap: the dialog is not modal.
  }
}

/**
 * A floating, draggable, resizable dialog placed on the window: the port of
 * `FloatingDialog` (`components/ui/FloatingDialog.tsx`). Used for the help
 * chat dialog and the Brahma Console. Persists position and size to
 * localStorage, under `storageKey`.
 *
 * By default it sits in the panel layer, beneath modals. `topmost` lifts it
 * into the floating layer above every modal (see `lib/ui/floating-layer.ts`):
 * it then belongs to no modal, so using it never dismisses the one beneath.
 *
 * It is a non-modal dialog: the page behind it stays usable, so it is
 * announced with `aria-modal="false"` and Tab is not trapped. Focus moves in
 * on open and returns to the opener on close. Escape closes it when pressed
 * inside it, or anywhere while no modal dialog is open (with one open, Escape
 * is the modal's).
 *
 * It floats over the whole window, so a dialog opened from inside it opens on
 * the window too, above it (#645).
 *
 * The body is the projected content; extra header controls are
 * `<ng-container qtFloatingDialogActions>…</ng-container>`. Projected content
 * is created when the dialog is, not when it opens. `storageKey` and
 * `initialGeometry` are read once, when the dialog is first drawn.
 *
 * @example
 * <qt-floating-dialog [open]="open()" (closed)="open.set(false)" title="Brahma Console" storageKey="quilltap:brahma-geometry" topmost>
 *   <p>The console.</p>
 * </qt-floating-dialog>
 */
@Component({
  selector: 'qt-floating-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FloatingDialogFocus, Icon],
  hostDirectives: [WindowDialogScope],
  // `title` is an input here, so a caller's plain attribute must not stay on
  // the host as a native tooltip.
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    @if (open()) {
      <div
        #dialog
        [class]="topmost() ? 'qt-floating-dialog qt-floating-dialog-topmost' : 'qt-floating-dialog'"
        [attr.data-qt-floating-layer]="topmost() ? floatingLayer : null"
        role="dialog"
        aria-modal="false"
        [attr.aria-labelledby]="titleId"
        tabindex="-1"
        qtFloatingDialogFocus
        [style.left.px]="geometry().x"
        [style.top.px]="geometry().y"
        [style.width.px]="geometry().width"
        [style.height.px]="geometry().height"
        [style.min-width.px]="minWidth()"
        [style.min-height.px]="minHeight()"
        (keydown)="onInsideKeydown($event)"
      >
        <div class="qt-floating-dialog-header" (mousedown)="onHeaderMouseDown($event)">
          <div [id]="titleId" class="qt-floating-dialog-title">{{ title() }}</div>
          <div class="qt-floating-dialog-actions">
            <ng-content select="[qtFloatingDialogActions]" />
            <button
              type="button"
              class="qt-floating-dialog-close"
              title="Close"
              aria-label="Close"
              (click)="closed.emit()"
            >
              <qt-icon name="close" class="w-4 h-4" />
            </button>
          </div>
        </div>
        <div class="qt-floating-dialog-body"><ng-content /></div>
      </div>
    }
  `,
})
export class FloatingDialog {
  /** Whether the dialog is open. */
  readonly open = input.required<boolean>();
  /** The title in the header, and the dialog's accessible name. */
  readonly title = input.required<string>();
  /** The localStorage key its position and size are kept under. */
  readonly storageKey = input('quilltap:help-dialog-geometry');
  /** Where and how large it starts when nothing is stored. */
  readonly initialGeometry = input<Partial<DialogGeometry>>();
  readonly minWidth = input(320);
  readonly minHeight = input(300);
  /** Float above every modal instead of beneath them. */
  readonly topmost = input(false, { transform: booleanAttribute });

  /** The dialog asks to close: Escape or the close button. */
  readonly closed = output<void>();
  /** The dialog was moved or resized. */
  readonly geometryChanged = output<DialogGeometry>();

  protected readonly titleId = mintDialogId();
  /** The value of the floating-layer marker attribute. */
  protected readonly floatingLayer = floatingLayerProps['data-qt-floating-layer'];

  private readonly injector = inject(Injector);
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');

  /** What is stored; made when first asked for, because the key is an input. */
  private store: WritableSignal<Partial<DialogGeometry>> | null = null;
  private stored(): WritableSignal<Partial<DialogGeometry>> {
    this.store ??= untracked(() =>
      runInInjectionContext(this.injector, () =>
        persistentState(this.storageKey(), this.initialGeometry() ?? {}, GEOMETRY_CODEC),
      ),
    );
    return this.store;
  }

  protected readonly geometry = computed(() =>
    constrainToViewport({ ...DEFAULT_GEOMETRY, ...this.stored()() }, this.minWidth(), this.minHeight()),
  );

  private dragging = false;
  private dragOffset = { x: 0, y: 0 };
  /** The dialog as last placed: it lives outside this component's element, so it is removed by hand. */
  private placed: HTMLElement | null = null;

  constructor() {
    // The dialog is placed on the window, so it floats over every pane.
    afterRenderEffect(() => {
      const dialog = this.dialog()?.nativeElement ?? null;
      if (this.placed && this.placed !== dialog) this.placed.remove();
      this.placed = dialog;
      const container = windowContainer();
      if (dialog && container && dialog.parentNode !== container) container.appendChild(dialog);
    });
    // Angular removes the dialog when it closes, but not when the whole
    // component is destroyed while it is open.
    inject(DestroyRef).onDestroy(() => this.placed?.remove());

    // Dragging by the title bar.
    effect((onCleanup) => {
      if (!this.open()) return;
      const onMouseMove = (event: MouseEvent) => {
        if (!this.dragging) return;
        this.updateGeometry({
          ...untracked(this.geometry),
          x: event.clientX - this.dragOffset.x,
          y: event.clientY - this.dragOffset.y,
        });
      };
      const onMouseUp = () => {
        this.dragging = false;
      };
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
      onCleanup(() => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
      });
    });

    // The reader resizes it by its corner (CSS); the new size is recorded.
    effect((onCleanup) => {
      const element = this.dialog()?.nativeElement;
      if (!element || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          const geometry = untracked(this.geometry);
          if (Math.abs(width - geometry.width) > 2 || Math.abs(height - geometry.height) > 2) {
            this.updateGeometry({ ...geometry, width, height });
          }
        }
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });

    // Escape elsewhere closes it only while no modal dialog is open:
    // otherwise that Escape belongs to the modal.
    effect((onCleanup) => {
      if (!this.open()) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const element = untracked(this.dialog)?.nativeElement;
        if (!element || element.contains(event.target as Node)) return;
        if (document.querySelector('[aria-modal="true"]')) return;
        this.closed.emit();
      };
      document.addEventListener('keydown', onKeyDown);
      onCleanup(() => document.removeEventListener('keydown', onKeyDown));
    });
  }

  /** Keep the dialog in the viewport, store where it is, and tell the caller. */
  private updateGeometry(next: DialogGeometry): void {
    const constrained = constrainToViewport(next, untracked(this.minWidth), untracked(this.minHeight));
    this.stored().set(constrained);
    this.geometryChanged.emit(constrained);
  }

  /**
   * Escape inside the dialog closes it; a topmost one swallows the key so the
   * modal beneath does not close too.
   */
  protected onInsideKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (this.topmost()) event.stopPropagation();
    this.closed.emit();
  }

  protected onHeaderMouseDown(event: MouseEvent): void {
    // Only drag from the title bar, not its buttons.
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    this.dragging = true;
    const geometry = this.geometry();
    this.dragOffset = { x: event.clientX - geometry.x, y: event.clientY - geometry.y };
  }
}
