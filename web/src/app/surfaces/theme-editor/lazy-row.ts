import { DestroyRef, Directive, ElementRef, afterNextRender, inject, input, signal } from '@angular/core';

const MARGIN = '800px 0px';

const callbacks = new Map<Element, (near: boolean) => void>();
const observers = new WeakMap<Element, IntersectionObserver>();
let viewportObserver: IntersectionObserver | null = null;

function observe(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) callbacks.get(entry.target)?.(entry.isIntersecting);
}

/** The observer for rows inside `root` (the viewport when null), made once. */
function observerFor(root: Element | null): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (!root) {
    viewportObserver ??= new IntersectionObserver(observe, { rootMargin: MARGIN });
    return viewportObserver;
  }
  let observer = observers.get(root);
  if (!observer) {
    observer = new IntersectionObserver(observe, { root, rootMargin: MARGIN });
    observers.set(root, observer);
  }
  return observer;
}

/**
 * A row that is mounted only near the viewport. The port of `LazyRow`
 * (`components/theme-editor/LazyRow.tsx`).
 *
 * Every section open is several hundred rows. A lazy row is an empty list
 * item of the row's last measured height until it comes within a screen or so
 * of the viewport; then its content mounts, and it unmounts again once it is
 * well out of sight, unless focus is inside it, so a field being typed in is
 * never taken away. The margin is measured in the panel that scrolls (the
 * nearest `[data-editor-scroll]` ancestor), so rows below its fold mount
 * before they are reached; one `IntersectionObserver` per such panel serves
 * every row. Without one (an old browser, the test DOM) every row is mounted.
 *
 * @example
 * <li qtLazyRow #row="qtLazyRow" [estimate]="150">@if (row.near()) { … }</li>
 */
@Directive({
  selector: 'li[qtLazyRow]',
  exportAs: 'qtLazyRow',
  host: {
    class: 'border-b qt-border-default last:border-b-0',
    '[style.height.px]': 'near() ? null : height()',
    '[attr.aria-hidden]': "near() ? null : 'true'",
  },
})
export class LazyRow {
  /** Height to hold before the row was ever measured. */
  readonly estimate = input.required<number>();

  private readonly nearState = signal(typeof IntersectionObserver === 'undefined');
  /** Whether the row is near enough to draw. */
  readonly near = this.nearState.asReadonly();
  private readonly measured = signal<number | null>(null);

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const element = this.element;
      const observer = observerFor(element.closest('[data-editor-scroll]'));
      if (!observer) return;
      callbacks.set(element, (near) => {
        if (near) {
          this.nearState.set(true);
          return;
        }
        if (element.contains(document.activeElement)) return;
        if (element.offsetHeight > 0) this.measured.set(element.offsetHeight);
        this.nearState.set(false);
      });
      observer.observe(element);
      destroyRef.onDestroy(() => {
        observer.unobserve(element);
        callbacks.delete(element);
      });
    });
  }

  protected height(): number {
    return this.measured() ?? this.estimate();
  }
}
