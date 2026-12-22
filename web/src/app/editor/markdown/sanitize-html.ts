/**
 * The one door for HTML drawn from Markdown in the Angular app.
 *
 * Everything the Markdown renderer produces (`lib/services/markdown-render-html.ts`),
 * and every piece of HTML the server rendered with it and sent along
 * (`renderedHtml`), passes through {@link sanitizeMarkdownHtml} before it
 * reaches the page. The renderer already drops raw HTML and blanks unsafe
 * URLs; this door does not rely on that, because the server's HTML arrives as
 * a string like any other.
 *
 * It keeps what the renderer writes and nothing else:
 *  - The elements of Markdown: headings, paragraphs, emphasis, lists (with
 *    the disabled checkbox of a task list), block quotes, code, tables, links,
 *    images, rules, line breaks, the footnote section, and the `span`s the
 *    roleplay layer and the highlighter wrap text in.
 *  - KaTeX's output: its `span`s with inline `style`, its MathML (with
 *    `semantics` and the TeX `annotation`), and the small inline `svg` /
 *    `path` / `line` it draws roots and stretched arrows with.
 *  - `class` everywhere, `href` / `target` / `rel` on links, `src` / `alt` /
 *    `title` on images, `id`, `data-*` and `aria-*`.
 *
 * What it removes, and why:
 *  - `<script>`, every `on*` handler, `javascript:` and every other URL
 *    scheme the renderer's own allowlist refuses (`lib/markdown/safe-urls.ts`)
 *    — script execution. `data:` URLs go too, images included: the renderer
 *    never writes one, as React's does not.
 *  - `<style>`, `<link>`, `<iframe>`, `<object>`, `<embed>`, forms and their
 *    controls, media elements and every other element not listed below. A
 *    removed element's text stays, as the renderer leaves the text of raw
 *    HTML; the content of `<script>`, `<style>` and their like goes with them.
 *  - In a `style` attribute, every declaration KaTeX does not write
 *    ({@link STYLE_PROPERTIES}), every value that is not plain lengths,
 *    colours and keywords, and any `position` but `relative`: nothing here can
 *    load a file, cover the page or leave the flow.
 *  - Any SVG beyond KaTeX's three elements: no `<image>`, `<use>`,
 *    `<foreignObject>`, animation or links. A diagram is not drawn here at
 *    all; its SVG has its own door (`sanitize-svg.ts`).
 *  - An `<input>` that is not a checkbox; a checkbox is always `disabled`.
 *  - A link `target` other than `_blank`; a link that has one always carries
 *    `rel="noopener noreferrer"`.
 *
 * The result is a `DocumentFragment` of the sanitised nodes themselves, to be
 * placed with `replaceChildren`: it is never serialised and parsed again, so
 * no second parse can read it differently, and Angular's `bypassSecurityTrust*`
 * is not needed.
 */

import DOMPurify, { type DOMPurify as DOMPurifyInstance } from 'dompurify';

/** The HTML elements the renderer writes. */
const HTML_TAGS: readonly string[] = [
  'a', 'blockquote', 'br', 'code', 'del', 'div', 'em',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'img', 'input', 'li', 'ol', 'p', 'pre', 'section', 'span', 'strong', 'sub', 'sup',
  'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
];

/** KaTeX's MathML wrapper elements, which DOMPurify's MathML profile leaves out. */
const KATEX_MATHML_TAGS: readonly string[] = ['semantics', 'annotation'];

/** The only SVG elements kept: what KaTeX draws with. */
const KATEX_SVG_TAGS: readonly string[] = ['svg', 'path', 'line'];

/** Attributes kept, beside the MathML profile's own, `data-*` and `aria-*`. */
const ATTRIBUTES: readonly string[] = [
  'class', 'id', 'style', 'title',
  // Links and images.
  'href', 'target', 'rel', 'src', 'alt',
  // Task-list checkboxes, list numbering, table alignment.
  'type', 'checked', 'disabled', 'start', 'align',
  // KaTeX: the TeX annotation, and its drawings.
  'encoding', 'width', 'height', 'viewbox', 'preserveaspectratio', 'd', 'x1', 'y1', 'x2', 'y2', 'stroke-width',
];

/**
 * The URL schemes of `lib/markdown/safe-urls.ts` (the renderer's rule, which
 * is react-markdown's plus `qtap://`), and relative URLs.
 */
const ALLOWED_URI = /^(?:(?:https?|ircs?|mailto|xmpp):|qtap:\/\/|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

/** The CSS properties KaTeX sets in a `style` attribute (its `CssStyle`). */
const STYLE_PROPERTIES: ReadonlySet<string> = new Set([
  'background-color',
  'border-bottom-width', 'border-color', 'border-right-style', 'border-right-width',
  'border-top-width', 'border-style', 'border-width',
  'bottom', 'color', 'height', 'left',
  'margin', 'margin-left', 'margin-right', 'margin-top',
  'min-width', 'padding-left', 'position', 'text-shadow', 'top', 'width', 'vertical-align',
]);

/** The CSS functions a kept value may call: colours and arithmetic. Never `url()`. */
const STYLE_FUNCTIONS: ReadonlySet<string> = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'calc']);

/** True when a CSS value is plain: lengths, numbers, keywords, hex colours and {@link STYLE_FUNCTIONS}. */
function isPlainCssValue(value: string): boolean {
  if (!/^[-\w\s.,%#()+*/]+$/.test(value)) return false;
  for (const call of value.matchAll(/([-\w]*)\(/g)) {
    if (!STYLE_FUNCTIONS.has(call[1].toLowerCase())) return false;
  }
  return true;
}

/** A `style` attribute reduced to the declarations KaTeX writes; `''` when none is left. */
function filterStyle(style: string): string {
  const kept: string[] = [];
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    if (!STYLE_PROPERTIES.has(property) || !isPlainCssValue(value)) continue;
    if (property === 'position' && value.toLowerCase() !== 'relative') continue;
    kept.push(`${property}:${value}`);
  }
  return kept.length > 0 ? `${kept.join(';')};` : '';
}

const SVG_NS = 'http://www.w3.org/2000/svg';

let purifier: DOMPurifyInstance | null = null;

function getPurifier(): DOMPurifyInstance {
  if (purifier) return purifier;
  // A private instance, so these hooks never touch any other DOMPurify user.
  const instance = DOMPurify(window);
  instance.addHook('uponSanitizeAttribute', (_node, data) => {
    const name = data.attrName.toLowerCase();
    if (name === 'style') {
      const filtered = filterStyle(data.attrValue);
      if (filtered === '') data.keepAttr = false;
      else data.attrValue = filtered;
      return;
    }
    if (name === 'href' || name === 'src' || name === 'xlink:href') {
      // DOMPurify lets an image keep a `data:` source whatever the URL rule says.
      const compact = data.attrValue.replace(/[\u0000-\u0020\u00a0\u1680\u180e\u2000-\u2029\u205f\u3000]/g, '').toLowerCase();
      if (compact.startsWith('data:')) data.keepAttr = false;
    }
  });
  instance.addHook('afterSanitizeAttributes', (node) => {
    // `a` is an SVG element too; in a drawing only KaTeX's three are kept.
    if (node.namespaceURI === SVG_NS && !KATEX_SVG_TAGS.includes(node.localName)) {
      node.remove();
      return;
    }
    if (node.nodeName === 'A' && node.hasAttribute('target')) {
      if (node.getAttribute('target') === '_blank') node.setAttribute('rel', 'noopener noreferrer');
      else node.removeAttribute('target');
    }
    if (node.nodeName === 'INPUT') {
      if (node.getAttribute('type') === 'checkbox') node.setAttribute('disabled', '');
      else node.remove();
    }
  });
  purifier = instance;
  return instance;
}

/**
 * Sanitise HTML drawn from Markdown and return its nodes, ready for
 * `element.replaceChildren(...)`. HTML that cannot be parsed yields nothing.
 */
export function sanitizeMarkdownHtml(html: string): DocumentFragment {
  const nodes = getPurifier().sanitize(html, {
    // The MathML profile alone: the HTML elements are the list above, not
    // DOMPurify's whole HTML profile (which has forms, media and `<style>`).
    USE_PROFILES: { mathMl: true },
    ADD_TAGS: [...HTML_TAGS, ...KATEX_MATHML_TAGS, ...KATEX_SVG_TAGS],
    ADD_ATTR: [...ATTRIBUTES],
    ALLOWED_URI_REGEXP: ALLOWED_URI,
    RETURN_DOM_FRAGMENT: true,
  });
  return nodes ?? document.createDocumentFragment();
}
