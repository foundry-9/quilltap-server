import { DestroyRef, Directive, ElementRef, effect, inject, input } from '@angular/core';

/**
 * Dresses one element in a theme without touching the page: it carries
 * `data-theme` and the theme's choices as `data-qt-<name>`, so the generated
 * registry defaults (re-declared on every `[data-theme]` element) and the
 * theme's own rules both apply inside it, and nothing outside it is touched.
 * The worn theme's descendant rules stop at the element
 * (`lib/themes/engine/boundary.ts`).
 *
 * With `css`, the theme's compiled CSS is put in a style element just before
 * the element and goes with it. The default theme has none and shows the
 * defaults alone.
 *
 * React spreads the choices as props and renders the style element itself
 * (`ThemePreviewPanel.tsx`, `ThemeIconSheet` in `ThemePreviewModal.tsx`); an
 * Angular template can do neither with names and rules it does not know, so
 * this directive does both.
 */
@Directive({
  selector: '[qtThemeScope]',
  host: { '[attr.data-theme]': 'themeId()' },
})
export class ThemeScope {
  readonly themeId = input.required<string>({ alias: 'qtThemeScope' });
  readonly choices = input<Record<string, string>>({}, { alias: 'qtThemeScopeChoices' });
  readonly css = input('', { alias: 'qtThemeScopeCss' });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

    effect((onCleanup) => {
      const names = Object.entries(this.choices()).map(([name, option]) => {
        element.setAttribute(`data-qt-${name}`, option);
        return `data-qt-${name}`;
      });
      onCleanup(() => names.forEach((name) => element.removeAttribute(name)));
    });

    let style: HTMLStyleElement | null = null;
    effect(() => {
      const css = this.css();
      if (!css) {
        style?.remove();
        style = null;
        return;
      }
      style ??= element.ownerDocument.createElement('style');
      style.textContent = css;
      if (!style.isConnected) element.before(style);
    });
    inject(DestroyRef).onDestroy(() => style?.remove());
  }
}
