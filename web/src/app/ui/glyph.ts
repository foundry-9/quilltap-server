import { ChangeDetectionStrategy, Component, Directive, computed, contentChild, input } from '@angular/core';

import { isMaskGlyph, type GlyphSize } from '@/lib/ui/glyph-draw-mode';
import { glyphSvgDataUri, glyphSvgForRead } from '@/lib/glyph/svg';

export { glyphDrawMode, isMaskGlyph } from '@/lib/ui/glyph-draw-mode';
export type { GlyphDrawMode, GlyphSize } from '@/lib/ui/glyph-draw-mode';

/**
 * Marks what a glyph draws with neither SVG nor emoji (the surface's default
 * icon, an abbreviation): `<qt-icon qtGlyphFallback name="tag" />`, or
 * `<ng-container qtGlyphFallback>AB</ng-container>`.
 */
@Directive({ selector: '[qtGlyphFallback]' })
export class GlyphFallback {}

type Drawn =
  | { mode: 'mask'; mask: string }
  | { mode: 'image'; uri: string }
  | { mode: 'emoji'; emoji: string }
  | { mode: 'fallback' }
  | null;

/**
 * The one renderer for the small mark that stands for a thing in a row, chip,
 * badge or card (a tag, a group, a project, an Atlas entry, an Inventory
 * object): the port of `Glyph` (`components/ui/glyph.tsx`).
 *
 * - `svg` present and monochrome (it paints only in `currentColor`): a span
 *   masked by the SVG and filled with the text colour, so a line icon follows
 *   the theme and a tag's foreground colour;
 * - `svg` present otherwise: an `<img>` of the SVG, drawn in its own colours;
 * - else `emoji`: the text;
 * - else the fallback (content marked `qtGlyphFallback`), or nothing.
 *
 * The SVG is never put into the DOM as markup, on any surface: it reaches the
 * page only as a data URI (`glyphSvgDataUri`), where nothing in it can run.
 * That is what makes a hand-edited `properties.json` or Atlas file safe to
 * draw though it bypassed the write-time sanitiser. A stored SVG over the cap
 * is treated as absent.
 *
 * The glyph is decorative (`aria-hidden`); the thing's name is always beside
 * it or in a `title`.
 *
 * @example
 * <qt-glyph [svg]="tag.svg" [emoji]="tag.emoji" size="inherit" />
 */
@Component({
  selector: 'qt-glyph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @let shape = drawn();
    @if (shape?.mode === 'mask') {
      <span
        class="qt-glyph qt-glyph-mask"
        [class]="classes()"
        [style.--qt-glyph-mask]="shape.mask"
        aria-hidden="true"
        data-glyph="mask"
        [attr.data-testid]="testId() ?? null"
      ></span>
    } @else if (shape?.mode === 'image') {
      <img
        [src]="shape.uri"
        alt=""
        aria-hidden="true"
        class="qt-glyph"
        [class]="classes()"
        data-glyph="image"
        [attr.data-testid]="testId() ?? null"
      />
    } @else if (shape?.mode === 'emoji') {
      <span class="qt-glyph" [class]="classes()" aria-hidden="true" data-glyph="emoji" [attr.data-testid]="testId() ?? null">{{
        shape.emoji
      }}</span>
    } @else if (shape?.mode === 'fallback') {
      <span class="qt-glyph" [class]="classes()" aria-hidden="true" data-glyph="fallback" [attr.data-testid]="testId() ?? null"
        ><ng-content
      /></span>
    }
  `,
})
export class Glyph {
  /** The thing's SVG glyph, if it has one. */
  readonly svg = input<string | null>();
  /** The thing's emoji glyph, if it has one. */
  readonly emoji = input<string | null>();
  /** `sm` (1.25rem), `md` (2rem), or `inherit` (one em of the surrounding text). */
  readonly size = input<GlyphSize>('sm');
  /** Extra classes on the glyph element. */
  readonly glyphClass = input('');
  /** Forwarded as `data-testid`, for tests and the surfaces that already name their glyph. */
  readonly testId = input<string>();

  private readonly fallback = contentChild(GlyphFallback);

  /** The size class beside `qt-glyph`, then the caller's. */
  protected readonly classes = computed(() => {
    const size = { sm: 'qt-glyph-sm', md: 'qt-glyph-md', inherit: 'qt-glyph-inherit' }[this.size()];
    return [size, this.glyphClass()].filter(Boolean).join(' ');
  });

  protected readonly drawn = computed<Drawn>(() => {
    const usable = glyphSvgForRead(this.svg());
    if (usable) {
      const uri = glyphSvgDataUri(usable);
      // The data URI is quoted for CSS `url()`; encodeURIComponent leaves no
      // bare quote, bracket or space in it.
      return isMaskGlyph(usable) ? { mode: 'mask', mask: `url("${uri}")` } : { mode: 'image', uri };
    }
    const emoji = this.emoji();
    if (emoji) return { mode: 'emoji', emoji };
    return this.fallback() ? { mode: 'fallback' } : null;
  });
}
