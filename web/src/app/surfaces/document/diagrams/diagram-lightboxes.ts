import { ApplicationRef, EnvironmentInjector, Injectable, createComponent, inject, type ComponentRef } from '@angular/core';

import { captureScrollAnchor } from '@/lib/ui/diagrams/scroll-anchor';

import { windowContainer } from '../../../ui/dialog-layer';
import { DiagramLightbox } from './diagram-lightbox';

export interface DiagramLightboxOptions {
  svg: string;
  label: string;
  /** The diagram on the page: where the reader's place is kept and focus returns. */
  trigger: HTMLElement;
}

/**
 * Opens and closes the diagram lightbox: the port of
 * `components/chat/diagrams/diagram-lightbox-host.tsx`. The lightbox stands on
 * the window by itself, not in the diagram's row, because a virtualized
 * transcript may take the row away while its diagram is being examined. One
 * lightbox at a time: opening another closes the first.
 */
@Injectable({ providedIn: 'root' })
export class DiagramLightboxes {
  private readonly appRef = inject(ApplicationRef);
  private readonly environment = inject(EnvironmentInjector);
  private current: { ref: ComponentRef<DiagramLightbox>; element: HTMLElement; restore: () => void } | null = null;

  open({ svg, label, trigger }: DiagramLightboxOptions): void {
    this.close();

    const restore = captureScrollAnchor(trigger);
    const root = document.createElement('div');
    root.className = 'qt-diagram-lightbox-root';
    const element = root.appendChild(document.createElement('div'));
    windowContainer()?.appendChild(root);
    const ref = createComponent(DiagramLightbox, { environmentInjector: this.environment, hostElement: element });
    ref.setInput('svg', svg);
    ref.setInput('label', label);
    ref.instance.closed.subscribe(() => this.close());
    this.current = { ref, element: root, restore };
    this.appRef.attachView(ref.hostView);
    ref.changeDetectorRef.detectChanges();
  }

  /** Close the lightbox, if one is open, and put the page back where it was. */
  close(): void {
    const current = this.current;
    if (!current) return;
    this.current = null;
    current.element.remove();
    current.restore();
    this.appRef.detachView(current.ref.hostView);
    current.ref.destroy();
  }
}
