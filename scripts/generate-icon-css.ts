/**
 * generate-icon-css.ts
 *
 * Regenerates `web/src/styles/qt-components/_icons.css` from the canonical icon
 * registry (`lib/icons/registry.ts`) — the single source of
 * truth for the default icon set.
 *
 * Run after adding, removing, or renaming an icon, or changing a default asset:
 *
 *   npm run generate:icon-css
 *
 * `--check` generates in memory, compares with the committed file and exits 1
 * when it is stale, writing nothing (`npm run lint` runs it).
 *
 * The output is committed and loaded as plain CSS in `<head>`; nothing
 * generates icon CSS at runtime, so there is no flash of unstyled icons.
 * Theme OVERRIDES are a separate concern, compiled into each theme's CSS
 * (see `iconOverrides` in `lib/themes/engine/compile.ts`).
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ICON_REGISTRY } from '../lib/icons/registry';

const OUT_PATH = join(process.cwd(), 'web', 'src', 'styles', 'qt-components', '_icons.css');

const HEADER = `/**
 * Quilltap Icon System — DEFAULT icon styles.
 *
 * !!! GENERATED FILE — DO NOT EDIT BY HAND !!!
 * Source of truth: lib/icons/registry.ts
 * Regenerate with: npm run generate:icon-css
 *
 * <Icon name="x" /> renders <span class="qt-icon" data-icon="x">. The glyph and
 * tint are pure CSS:
 *   - mask  mode: a mask-image of the default SVG, tinted by currentColor.
 *   - image mode: a full-colour background-image (the brand quill), no tint.
 *
 * The paint is driven by two derived custom properties, exactly one of which is
 * a URL: --_qt-icon-mask (mask mode) and --_qt-icon-bg (image mode). Theme
 * bundles override an icon by re-declaring its [data-icon="name"] rule in the
 * injected (UNLAYERED) theme <style> block, which beats these @layer rules and
 * wins.
 *
 * These rules live in @layer components (like every other qt- file) so the
 * .qt-icon size default loses to Tailwind w- / h- sizing utilities (@layer
 * utilities), which must drive each call site box size.
 */`;

const BASE = `
.qt-icon {
  display: inline-block;
  width: 1em;
  height: 1em;
  vertical-align: -0.125em; /* match the optical baseline of the inline SVGs replaced */
  flex: none;               /* never shrink inside a flex row of [icon] [label] */
  background-repeat: no-repeat;
  background-position: center;
  background-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}

/* Shared paint mechanics. Per-icon rules below pick exactly one of the two
   derived vars (the other resolves to \`none\`), selecting mask vs image mode. */
[data-icon] {
  background-color: currentColor;
  -webkit-mask-image: var(--_qt-icon-mask, none);
  mask-image: var(--_qt-icon-mask, none);
  background-image: var(--_qt-icon-bg, none);
}

/* Windows High Contrast / forced colors replaces every background-color with
   the system Canvas colour, which would paint each masked glyph the same colour
   as the page behind it, so the icon opts out. \`none\` alone would keep the
   theme's own text colour, which may match the forced page;
   \`preserve-parent-color\` takes the forced text colour of the element around
   the icon instead. \`none\` stays as the fallback for browsers without it.
   The forced colour arrives by inheritance only, so a colour class on the icon
   itself (qt-text-secondary and the like, in a later layer) has to give way:
   hence \`inherit !important\`. */
@media (forced-colors: active) {
  [data-icon] {
    forced-color-adjust: none;
    forced-color-adjust: preserve-parent-color;
    color: inherit !important;
  }
}
`;

function ruleFor(name: string, def: { defaultFile: string; defaultMode: string }): string {
  const url = `url("${def.defaultFile}")`;
  if (def.defaultMode === 'image') {
    // Full-colour: paint a background-image, no mask, no currentColor tint.
    return `[data-icon="${name}"] { --_qt-icon-mask: none; --_qt-icon-bg: ${url}; background-color: transparent; }`;
  }
  // Monochrome: mask the box and let currentColor show through.
  return `[data-icon="${name}"] { --_qt-icon-mask: ${url}; --_qt-icon-bg: none; }`;
}

const rules = Object.entries(ICON_REGISTRY)
  .map(([name, def]) => ruleFor(name, def))
  .join('\n');

const content = `${HEADER}\n\n@layer components {\n${BASE}\n/* ---- per-icon defaults (generated from lib/icons/registry.ts) ---- */\n${rules}\n}\n`;

// Guard: a stray "*/" in the header/base prose closes a CSS comment early and
// breaks the whole stylesheet (e.g. writing "w-*/h-*" instead of "w- / h-").
// An unbalanced count means exactly that — fail loudly rather than emit broken CSS.
const opens = (content.match(/\/\*/g) ?? []).length;
const closes = (content.match(/\*\//g) ?? []).length;
if (opens !== closes) {
  throw new Error(
    `Refusing to write icon CSS: unbalanced comment markers (${opens} "/*" vs ${closes} "*/"). ` +
      `Check the HEADER/BASE prose for a stray "*/" sequence (e.g. "w-*/h-*").`,
  );
}

if (process.argv.includes('--check')) {
  const committed = existsSync(OUT_PATH) ? readFileSync(OUT_PATH, 'utf8') : null;
  if (committed !== content) {
    console.error(
      `check-icon-css: web/src/styles/qt-components/_icons.css is ${committed === null ? 'missing' : 'stale'}: run \`npm run generate:icon-css\`.`,
    );
    process.exit(1);
  }
  console.log('check-icon-css: web/src/styles/qt-components/_icons.css is current.');
} else {
  writeFileSync(OUT_PATH, content, 'utf8');
  console.log(`Wrote ${Object.keys(ICON_REGISTRY).length} icon rules to ${OUT_PATH}`);
}
