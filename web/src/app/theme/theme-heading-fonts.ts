import { DOCUMENT } from '@angular/common';
import { DestroyRef, effect, inject } from '@angular/core';

import { HEADING_FONTS_STYLE_ID, headingFontFacesCss } from '@/lib/ui/theme/heading-fonts';
import type { ThemeSummary } from '@/lib/ui/theme/types';

/**
 * Loads each listed theme's heading font (when it is a bundle font) so a theme
 * picker can set the theme's name in its own face: the port of
 * `useThemeHeadingFonts` (`components/providers/theme/use-theme-heading-fonts.ts`).
 * One shared style element; the faces are only declared, so the browser
 * fetches a font only when a name is drawn in it. The rules and the element's
 * id are `lib/ui/theme/heading-fonts.ts`, shared with React.
 *
 * Call it where it may inject; the fonts stay while the caller lives.
 */
export function injectThemeHeadingFonts(themes: () => readonly (ThemeSummary | null | undefined)[]): void {
  const document = inject(DOCUMENT);
  const remove = () => document.getElementById(HEADING_FONTS_STYLE_ID)?.remove();

  effect((onCleanup) => {
    const css = headingFontFacesCss(themes());
    if (!css) return;
    let style = document.getElementById(HEADING_FONTS_STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = HEADING_FONTS_STYLE_ID;
      document.head.appendChild(style);
    }
    style.textContent = css;
    onCleanup(remove);
  });

  inject(DestroyRef).onDestroy(remove);
}
