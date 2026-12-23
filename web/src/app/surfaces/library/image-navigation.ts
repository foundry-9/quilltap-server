import { effect } from '@angular/core';

import { windowContainer } from '../../ui/dialog-layer';

export interface ImageNavigationOptions {
  /** Whether the viewer is open. */
  open: () => boolean;
  /** Escape was pressed. */
  onClose: () => void;
  /** The left arrow was pressed; heard only while `hasPrevious` answers true. */
  onPrevious?: () => void;
  hasPrevious?: () => boolean;
  /** The right arrow was pressed; heard only while `hasNext` answers true. */
  onNext?: () => void;
  hasNext?: () => boolean;
  /** Whether Escape is heard; true by default. */
  handleEscape?: () => boolean;
}

/**
 * The keys of a picture viewer and the page's scroll lock while it is open:
 * the port of `useImageNavigation` (`hooks/useImageNavigation.ts`). Escape
 * closes, the arrows step to the previous and next picture. Call it in an
 * injection context.
 */
export function imageNavigation(options: ImageNavigationOptions): void {
  effect((onCleanup) => {
    if (!options.open()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (options.handleEscape?.() ?? true)) options.onClose();
      else if (event.key === 'ArrowLeft' && options.hasPrevious?.()) options.onPrevious?.();
      else if (event.key === 'ArrowRight' && options.hasNext?.()) options.onNext?.();
    };
    const page = windowContainer();
    document.addEventListener('keydown', onKeyDown);
    if (page) page.style.overflow = 'hidden';
    onCleanup(() => {
      document.removeEventListener('keydown', onKeyDown);
      if (page) page.style.overflow = '';
    });
  });
}
