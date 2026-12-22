import { effect } from '@angular/core';

import { injectNarrowLayout } from '../ui/narrow-layout';

/** The `<html>` custom property the narrow `.qt-app-layout` takes its height from. */
export const APP_HEIGHT_PROPERTY = '--qt-app-height';

/**
 * Keeps `--qt-app-height` on `<html>` equal to `visualViewport.height` while
 * the viewport is narrow, for browsers that leave an on-screen keyboard over
 * the page; removes the property when the viewport is wide. The port of
 * `NarrowLayoutProvider` (`hooks/useNarrowLayout.ts`).
 *
 * Call it once, in an injection context (the workspace shell does).
 */
export function keepAppHeight(): void {
  const narrow = injectNarrowLayout();
  effect((onCleanup) => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    if (!narrow() || !viewport) {
      root.style.removeProperty(APP_HEIGHT_PROPERTY);
      return;
    }
    const apply = () => root.style.setProperty(APP_HEIGHT_PROPERTY, `${Math.round(viewport.height)}px`);
    apply();
    viewport.addEventListener('resize', apply);
    onCleanup(() => {
      viewport.removeEventListener('resize', apply);
      root.style.removeProperty(APP_HEIGHT_PROPERTY);
    });
  });
}
