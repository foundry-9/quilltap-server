/**
 * Glyph SVGs — the one sanitiser every stored glyph SVG passes through on
 * write (tags, groups, projects, Atlas entries, Inventory objects), and the
 * helpers `<Glyph>` draws with.
 *
 * A glyph is an icon, not a document: it is rendered through an `<img>` data
 * URI or a CSS mask (where no script can run anyway), but it is also stored,
 * exported and shown in the Scriptorium, so it is cleaned on write. The
 * sanitiser is an allowlist over a small tokenizer — no DOM on the server:
 *
 *   - the root must be `<svg>`; comments, CDATA, processing instructions and
 *     `<!DOCTYPE>` (and with it any entity declaration) are dropped;
 *   - only drawing elements survive; `script`, `style`, `foreignObject` and
 *     every element not on the list are dropped with their contents;
 *   - `on*` attributes are dropped, as is `href` / `xlink:href` unless it
 *     names a fragment (`#id`), any value carrying `javascript:` or a
 *     `url(` that is not `url(#…)`, and `style` carrying `url(` at all;
 *   - the result may be at most {@link GLYPH_SVG_MAX_BYTES}.
 *
 * `data:image/svg+xml` for a stored glyph is built here and nowhere else
 * (`__tests__/unit/lib/glyph/glyph-chokepoint.test.ts`).
 *
 * Client-safe: pure.
 *
 * @module lib/glyph/svg
 */

import { DomainError } from '@/lib/domain-error';
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types';

/**
 * The glyph is not an SVG, or is too large once cleaned: a 400, with
 * `INVALID_SVG` in `details.code` so an editor can show the message under the
 * SVG box.
 */
export class GlyphSvgError extends DomainError {
  constructor(message: string) {
    super(message, { status: 400, code: null, details: { code: 'INVALID_SVG' } });
    this.name = 'GlyphSvgError';
  }
}

const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect',
  'title', 'desc', 'defs', 'symbol', 'use', 'lineargradient', 'radialgradient', 'stop',
  'clippath', 'mask', 'pattern', 'text', 'tspan', 'marker',
]);

const HREF_ATTRIBUTES = new Set(['href', 'xlink:href']);

/** True when an attribute and its value are safe to keep. */
function keepAttribute(name: string, value: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith('on')) return false;
  const compact = value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
  if (compact.includes('javascript:') || compact.includes('data:') || compact.includes('vbscript:')) return false;
  if (HREF_ATTRIBUTES.has(lower)) return value.trim().startsWith('#');
  if (lower === 'style') return !compact.includes('url(') && !compact.includes('expression(') && !compact.includes('@import');
  // Paint and clip references may only point inside the glyph.
  const urls = compact.match(/url\(([^)]*)\)/g) ?? [];
  return urls.every((url) => /^url\(['"]?#/.test(url));
}

const escapeAttribute = (value: string) =>
  value.replace(/&(?![a-z0-9#]+;)/gi, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const ATTRIBUTE_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** Rebuild a start tag from its allowed attributes. */
function cleanStartTag(name: string, rawAttributes: string, selfClosing: boolean): string {
  const kept: string[] = [];
  for (const match of rawAttributes.matchAll(ATTRIBUTE_RE)) {
    const attr = match[1];
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    if (!/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(attr)) continue;
    if (!keepAttribute(attr, value)) continue;
    kept.push(`${attr}="${escapeAttribute(value)}"`);
  }
  const attrs = kept.length > 0 ? ` ${kept.join(' ')}` : '';
  return `<${name}${attrs}${selfClosing ? '/>' : '>'}`;
}

/**
 * Clean an operator's SVG. Returns null for an empty input, the cleaned
 * markup otherwise; throws {@link GlyphSvgError} when the input is not an
 * `<svg>` or the result is over the cap.
 */
export function sanitizeGlyphSvg(input: string | null | undefined): string | null {
  if (input == null) return null;
  const source = input.trim();
  if (source.length === 0) return null;

  const out: string[] = [];
  // Names of open elements; a `null` entry marks an element being dropped.
  const stack: Array<string | null> = [];
  let dropping = 0;
  let sawRoot = false;
  let i = 0;

  const emit = (chunk: string) => {
    if (dropping === 0) out.push(chunk);
  };

  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt < 0) {
      emit(escapeText(source.slice(i)));
      break;
    }
    if (lt > i) emit(escapeText(source.slice(i, lt)));

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      i = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      // A DOCTYPE, with any internal subset in brackets.
      let depth = 0;
      let j = lt + 2;
      for (; j < source.length; j++) {
        const ch = source[j];
        if (ch === '[') depth++;
        else if (ch === ']') depth--;
        else if (ch === '>' && depth <= 0) break;
      }
      i = j + 1;
      continue;
    }

    const gt = findTagEnd(source, lt + 1);
    if (gt < 0) break;
    const rawTag = source.slice(lt + 1, gt);
    i = gt + 1;

    if (rawTag.startsWith('/')) {
      const name = rawTag.slice(1).trim().toLowerCase();
      // Close back to the matching open element, ignoring a stray close.
      const at = lastIndexOfName(stack, name);
      if (at < 0) continue;
      while (stack.length > at) {
        const top = stack.pop();
        if (top === null) dropping--;
        else if (dropping === 0) out.push(`</${top}>`);
      }
      continue;
    }

    const nameMatch = /^([a-zA-Z][-a-zA-Z0-9_:.]*)/.exec(rawTag);
    if (!nameMatch) continue;
    const name = nameMatch[1];
    const lower = name.toLowerCase();
    const selfClosing = rawTag.endsWith('/');
    const rawAttributes = rawTag.slice(name.length, selfClosing ? -1 : undefined);

    if (!sawRoot) {
      if (lower !== 'svg') throw new GlyphSvgError('An SVG glyph must start with an <svg> element');
      sawRoot = true;
    }

    const allowed = ALLOWED_ELEMENTS.has(lower);
    if (!allowed) {
      if (!selfClosing) {
        stack.push(null);
        dropping++;
      }
      continue;
    }
    emit(cleanStartTag(name, rawAttributes, selfClosing));
    if (!selfClosing) stack.push(name);
  }

  // Close anything left open.
  while (stack.length > 0) {
    const top = stack.pop();
    if (top === null) dropping--;
    else out.push(`</${top}>`);
  }

  if (!sawRoot) throw new GlyphSvgError('An SVG glyph must start with an <svg> element');
  const cleaned = out.join('').trim();
  if (new TextEncoder().encode(cleaned).length > GLYPH_SVG_MAX_BYTES) {
    throw new GlyphSvgError(`An SVG glyph may be at most ${GLYPH_SVG_MAX_BYTES / 1024} KB`);
  }
  return cleaned;
}

/** The index of the `>` closing a tag, skipping quoted attribute values. */
function findTagEnd(source: string, from: number): number {
  let quote: string | null = null;
  for (let j = from; j < source.length; j++) {
    const ch = source[j];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return j;
    }
  }
  return -1;
}

function lastIndexOfName(stack: ReadonlyArray<string | null>, name: string): number {
  for (let k = stack.length - 1; k >= 0; k--) {
    const entry = stack[k];
    if (entry !== null && entry.toLowerCase() === name) return k;
    // A dropped element closes by its own name too; it was pushed as null,
    // so a close tag for a dropped element matches the nearest null.
    if (entry === null && !ALLOWED_ELEMENTS.has(name)) return k;
  }
  return -1;
}

function escapeText(text: string): string {
  return text.replace(/&(?![a-z0-9#]+;)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * The markup with the SVG namespace on its root. Inline in HTML an `<svg>`
 * needs none, so pasted icons often lack it; as an image (an `<img>` or a
 * mask) a browser draws nothing without it.
 */
function withSvgNamespace(svg: string): string {
  const root = /<svg\b[^>]*>/i.exec(svg);
  if (!root || /\sxmlns\s*=/i.test(root[0])) return svg;
  const at = root.index + 4;
  return `${svg.slice(0, at)} xmlns="${SVG_NAMESPACE}"${svg.slice(at)}`;
}

/** The `<img src>` (or mask image) a glyph renders through. */
export function glyphSvgDataUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(withSvgNamespace(svg))}`;
}

/** The size of an SVG in UTF-8 bytes, which is what the cap counts. */
export function glyphSvgBytes(svg: string): number {
  return new TextEncoder().encode(svg).length;
}

/**
 * A stored SVG as a reader should use it: null when absent, empty, or over
 * the cap. A file edited by hand bypassed the write-time sanitiser and its
 * cap; an over-cap one is treated as no glyph rather than failing the read.
 * The SVG is still never inlined, so nothing in it can run.
 */
export function glyphSvgForRead(svg: string | null | undefined): string | null {
  if (typeof svg !== 'string' || svg.trim().length === 0) return null;
  return glyphSvgBytes(svg) > GLYPH_SVG_MAX_BYTES ? null : svg;
}

const PAINT_PROPERTIES = ['fill', 'stroke', 'stop-color', 'color'];
const PAINT_ATTRIBUTE_RE = /\s(fill|stroke|stop-color|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const STYLE_ATTRIBUTE_RE = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const NON_MONOCHROME_ELEMENT_RE = /<\s*(lineargradient|radialgradient|pattern)\b/i;

/** True for a paint value that follows the text colour or paints nothing. */
function isMonochromePaint(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v === 'currentcolor' || v === 'none';
}

/**
 * True when an SVG paints only in `currentColor` (or not at all): every
 * `fill`, `stroke`, `stop-color` and `color`, as an attribute or inside a
 * `style` attribute, is `currentColor` or `none` or absent, and there is no
 * gradient or pattern. Such an SVG is drawn as a mask in the surrounding text
 * colour; any other is drawn as it is. Computed from the markup, never stored.
 */
export function glyphSvgIsMonochrome(svg: string): boolean {
  if (NON_MONOCHROME_ELEMENT_RE.test(svg)) return false;
  for (const match of svg.matchAll(PAINT_ATTRIBUTE_RE)) {
    if (!isMonochromePaint(match[2] ?? match[3] ?? '')) return false;
  }
  for (const match of svg.matchAll(STYLE_ATTRIBUTE_RE)) {
    const declarations = (match[1] ?? match[2] ?? '').split(';');
    for (const declaration of declarations) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      const property = declaration.slice(0, colon).trim().toLowerCase();
      if (!PAINT_PROPERTIES.includes(property)) continue;
      if (!isMonochromePaint(declaration.slice(colon + 1))) return false;
    }
  }
  return true;
}
