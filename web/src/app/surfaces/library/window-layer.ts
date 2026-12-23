import { DestroyRef, Directive, ElementRef, afterNextRender, inject, output } from '@angular/core';

import { windowContainer } from '../../ui/dialog-layer';

/**
 * A picture viewer's overlay: moved to the window, above every pane, and
 * marked as a window-wide layer so a dialog opened over it opens there too
 * (React's `createPortal(…, document.body)` with `windowLayerProps`). Drawn in
 * place it would be trapped in `.qt-workspace`'s stacking context, under the
 * sticky page toolbar (bug 99).
 *
 * `dismissed` fires for a press on the backdrop: any click that is not on a
 * control or inside a {@link KeepsViewerOpen} part.
 */
@Directive({ selector: '[qtWindowLayer]', host: { 'data-qt-window-layer': '' } })
export class WindowLayer {
  readonly dismissed = output<void>();

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('button, a')) return;
      this.dismissed.emit();
    };
    element.addEventListener('click', onClick);
    afterNextRender(() => windowContainer()?.appendChild(element));
    // Angular removes only the component's host when a whole view goes, and
    // this element is no longer inside it.
    inject(DestroyRef).onDestroy(() => {
      element.removeEventListener('click', onClick);
      element.remove();
    });
  }
}

/** A part of a viewer whose clicks are its own: the picture, the caption. */
@Directive({ selector: '[qtKeepsViewerOpen]' })
export class KeepsViewerOpen {
  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const stop = (event: Event) => event.stopPropagation();
    element.addEventListener('click', stop);
    inject(DestroyRef).onDestroy(() => element.removeEventListener('click', stop));
  }
}
