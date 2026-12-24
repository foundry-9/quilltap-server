import { DestroyRef, Directive, ElementRef, Injectable, inject, signal } from '@angular/core';

/** The space between the toast stack and the window's edge, and between it and what it is kept off. */
export const TOAST_EDGE_PX = 20;
/** The widest a toast is drawn. */
export const TOAST_MAX_WIDTH_PX = 400;

/**
 * How far up the window the toast stack begins, so that it never lies over the
 * controls marked with `qtToastsClear`: a toast waits while the pointer is on
 * it, so one over a button would be held there by the person reaching for it.
 */
@Injectable({ providedIn: 'root' })
export class ToastClearance {
  private readonly elements = new Set<HTMLElement>();
  private readonly from = signal(TOAST_EDGE_PX);
  /** The stack's distance from the foot of the window, in pixels. */
  readonly bottom = this.from.asReadonly();

  /** Keeps the stack off `element` until the returned function is called. */
  add(element: HTMLElement): () => void {
    this.elements.add(element);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.measure());
    sizes?.observe(element);
    return () => {
      sizes?.disconnect();
      this.elements.delete(element);
      this.measure();
    };
  }

  measure(): void {
    let bottom = TOAST_EDGE_PX;
    for (const element of this.elements) {
      const { top, left, right, width, height } = element.getBoundingClientRect();
      // In a tab behind another it has no size.
      if (width === 0 || height === 0) continue;
      const beside = right <= window.innerWidth - TOAST_EDGE_PX - TOAST_MAX_WIDTH_PX || left >= window.innerWidth - TOAST_EDGE_PX;
      if (!beside) bottom = Math.max(bottom, Math.round(window.innerHeight - top) + TOAST_EDGE_PX);
    }
    this.from.set(bottom);
  }
}

/** Marks controls at the foot of the window that the toast stack must stand clear of. */
@Directive({ selector: '[qtToastsClear]' })
export class ToastsClear {
  constructor() {
    const release = inject(ToastClearance).add(inject<ElementRef<HTMLElement>>(ElementRef).nativeElement);
    inject(DestroyRef).onDestroy(release);
  }
}
