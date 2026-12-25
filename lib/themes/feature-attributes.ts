/**
 * The app-owned behaviour a theme switches on, and the `<html>` attribute
 * that carries each one.
 *
 * Read by the client's theme provider (`applyThemeToDom`) and by the server's
 * theme snapshot, so it sits below both. No imports.
 *
 * @module lib/themes/feature-attributes
 */

/** App-owned behaviour a theme switches on. */
export interface ThemeFeatureFlags {
  pageBackground: boolean;
  focusRing: boolean;
  scrollbar: boolean;
}

/**
 * App-owned theme behaviour a theme can switch on (Calliope Live, Spec A).
 * Each is an attribute on <html> that keys rules in
 * web/src/styles/qt-components/_base.css:
 * - `pageBackground` → `data-qt-page-background`: paint --qt-page-background-image
 *   behind the app and make the page surfaces transparent over it;
 * - `focusRing` → `data-qt-focus-ring`: the app's :focus-visible ring;
 * - `scrollbar` → `data-qt-scrollbar`: WebKit scrollbar styling from the
 *   --qt-scrollbar-* tokens.
 * The default theme switches none of them on.
 */
export interface ThemeDomFeatures {
  pageBackground?: boolean;
  focusRing?: boolean;
  scrollbar?: boolean;
}

export const THEME_FEATURE_ATTRIBUTES: Readonly<Record<keyof ThemeDomFeatures, string>> = {
  pageBackground: 'data-qt-page-background',
  focusRing: 'data-qt-focus-ring',
  scrollbar: 'data-qt-scrollbar',
};
