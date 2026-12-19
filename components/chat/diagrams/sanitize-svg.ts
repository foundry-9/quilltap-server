/**
 * The one door for diagram SVG markup.
 *
 * Model-written ```svg blocks and Graphviz output both pass through
 * {@link sanitizeSvg} before they reach the page. Mermaid's own output does
 * not: it is produced under `securityLevel: 'strict'`, and Mermaid 13 writes
 * labels as SVG text only — no HTML, no `<style>`, no `<foreignObject>`, no
 * script URLs. It passes through {@link confineMermaidSvg} instead, which
 * handles the two things Mermaid does emit that a diagram should not carry
 * as-is: links and image shapes.
 *
 * What {@link sanitizeSvg} strips, and why:
 *  - `<script>`, every `on*` handler, `javascript:` URLs — script execution.
 *  - `<foreignObject>` — an HTML island inside the SVG, outside every rule here.
 *  - `<style>` — inline SVG is not a sandbox: a `<style>` in it styles the
 *    whole page.
 *  - `<image>`, and every `href` / `xlink:href` that is not a `#fragment` —
 *    external fetches, and a photo smuggled past the "Salon Images" quick-hide.
 *  - Any attribute value that is not plain CSS-safe drawing text: a backslash
 *    (a CSS escape), or a CSS function outside {@link ALLOWED_FUNCTIONS} —
 *    which includes `url(...)` other than `url(#fragment)`. Diagrams load
 *    nothing from elsewhere.
 *  - In a `style` attribute, every declaration whose property is not a
 *    drawing property ({@link DRAWING_PROPERTIES}), and `!important`. A
 *    drawing styles its own shapes and text; its place and size on the page
 *    are the renderer's to set.
 *  - On the root `<svg>`, `class` (with no `<style>`, it could only match the
 *    page's own rules) and `transform`, and no transform property in `style`.
 *
 * {@link confineMermaidSvg} makes every web or mail link in a Mermaid drawing
 * open in a new tab and drops any other link target, and drops every image
 * that is not inline `data:`.
 */

import DOMPurify, { type DOMPurify as DOMPurifyInstance } from 'dompurify'

const SVG_NS = 'http://www.w3.org/2000/svg'

let purifier: DOMPurifyInstance | null = null

/**
 * CSS properties a `style` attribute may set on any element: paint, text and
 * the like. Nothing that places or sizes a box.
 */
const DRAWING_PROPERTIES: ReadonlySet<string> = new Set([
  'fill', 'fill-opacity', 'fill-rule',
  'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'opacity', 'color', 'background', 'background-color',
  'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity', 'lighting-color',
  'paint-order', 'vector-effect', 'shape-rendering', 'text-rendering', 'image-rendering',
  'color-interpolation', 'color-interpolation-filters',
  'marker', 'marker-start', 'marker-mid', 'marker-end',
  'clip-path', 'clip-rule', 'mask', 'filter',
  'font', 'font-family', 'font-size', 'font-style', 'font-weight', 'font-variant', 'font-stretch',
  'letter-spacing', 'word-spacing', 'text-anchor', 'text-decoration',
  'dominant-baseline', 'alignment-baseline', 'baseline-shift',
  'writing-mode', 'direction', 'white-space', 'visibility',
])

/** Further `style` properties allowed below the root, where the `<svg>` viewport confines them. */
const INNER_PROPERTIES: ReadonlySet<string> = new Set([
  'transform', 'transform-origin', 'transform-box', 'display',
])

/** Root `<svg>` attributes dropped outright. */
const ROOT_DROPPED_ATTRIBUTES: ReadonlySet<string> = new Set(['class', 'transform'])

/**
 * The CSS functions an attribute value may call: colours, variables and
 * arithmetic, transform functions, two filter functions, and `url()` — the
 * last only as a `url(#fragment)` reference to an element of the drawing
 * (gradients, patterns, clip paths, masks, markers, filters).
 */
const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix',
  'var', 'calc', 'min', 'max', 'clamp',
  'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley',
  'rotate', 'skew', 'skewx', 'skewy', 'matrix',
  'blur', 'drop-shadow',
  'url',
])

/** Attributes holding prose rather than CSS: left to DOMPurify alone. */
function isTextAttribute(name: string): boolean {
  return name.startsWith('aria-') || name === 'xlink:title' || name === 'id' || name === 'role'
    || name === 'lang' || name === 'xml:lang'
}

/**
 * True when a CSS value is plain drawing text: no backslash, and every
 * function it calls is in {@link ALLOWED_FUNCTIONS}, with `url()` naming only
 * a `#fragment`. Quoted strings are skipped, ending where CSS ends them (at
 * the closing quote or a line break).
 */
function isSafeCssValue(value: string): boolean {
  if (value.includes('\\')) return false
  let i = 0
  while (i < value.length) {
    const ch = value[i]
    if (ch === '"' || ch === "'") {
      i += 1
      while (i < value.length && value[i] !== ch && !/[\n\r\f]/.test(value[i])) i += 1
      i += 1
      continue
    }
    if (ch === '(') {
      const name = (/[-\w\u0080-\uffff]*$/.exec(value.slice(0, i))?.[0] ?? '').toLowerCase()
      if (name !== '') {
        if (!ALLOWED_FUNCTIONS.has(name)) return false
        if (name === 'url' && !/^\(\s*(['"]?)#[^'"()\s]*\1\s*\)/.test(value.slice(i))) return false
      }
    }
    i += 1
  }
  return true
}

/** Split a `style` attribute into declarations, leaving `;` inside quotes alone. */
function splitDeclarations(style: string): string[] | null {
  const parts: string[] = []
  let quote: string | null = null
  let current = ''
  for (const ch of style) {
    if (quote) {
      if (ch === quote || /[\n\r\f]/.test(ch)) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ';') {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (quote) return null
  parts.push(current)
  return parts
}

/**
 * Keep only the drawing declarations of a `style` attribute, without
 * `!important`; `null` when none is left. A comment or a backslash anywhere
 * drops the whole attribute.
 */
function filterStyle(style: string, isRoot: boolean): string | null {
  if (style.includes('/*') || style.includes('\\')) return null
  const declarations = splitDeclarations(style)
  if (!declarations) return null
  const kept: string[] = []
  for (const declaration of declarations) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim()
    if (!value) continue
    const allowed = DRAWING_PROPERTIES.has(property) || (!isRoot && INNER_PROPERTIES.has(property))
    if (!allowed || !isSafeCssValue(value)) continue
    kept.push(`${property}:${value}`)
  }
  return kept.length > 0 ? kept.join(';') : null
}

/** True for the outermost `<svg>` of the drawing (its parent is not SVG). */
function isRootSvg(node: Element): boolean {
  return node.localName === 'svg' && node.parentElement?.namespaceURI !== SVG_NS
}

function getPurifier(): DOMPurifyInstance {
  if (purifier) return purifier
  // A private instance, so these hooks never touch any other DOMPurify user.
  const instance = DOMPurify(window)
  instance.addHook('uponSanitizeAttribute', (node, data) => {
    const name = data.attrName.toLowerCase()
    const value = data.attrValue.trim()
    if (name === 'href' || name === 'xlink:href') {
      if (!value.startsWith('#')) data.keepAttr = false
      return
    }
    const isRoot = isRootSvg(node)
    if (isRoot && ROOT_DROPPED_ATTRIBUTES.has(name)) {
      data.keepAttr = false
      return
    }
    if (name === 'style') {
      const filtered = filterStyle(value, isRoot)
      if (filtered === null) data.keepAttr = false
      else data.attrValue = filtered
      return
    }
    if (isTextAttribute(name)) return
    if (!isSafeCssValue(value)) data.keepAttr = false
  })
  purifier = instance
  return instance
}

/**
 * Sanitize an SVG document and return it as standalone markup (namespaced,
 * so it also stands on its own as a downloaded `.svg` file), or `null` when
 * the result is not exactly one `<svg>` element.
 */
export function sanitizeSvg(svg: string): string | null {
  const root = sanitizeSvgElement(svg)
  return root ? new XMLSerializer().serializeToString(root) : null
}

/** As {@link sanitizeSvg}, returning the live element rather than markup. */
export function sanitizeSvgElement(svg: string): SVGSVGElement | null {
  const fragment = getPurifier().sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'style', 'image', 'iframe', 'object', 'embed'],
    // DOMPurify leaves <use> out of its SVG profile because it can pull in an
    // external document; the href hook above confines it to #fragments, which
    // is all a hand-drawn SVG needs it for (repeating a shape).
    ADD_TAGS: ['use'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })
  // Since DOMPurify 3.5.1 the fragment is null when the input cannot be parsed.
  if (!fragment) return null
  const elements = Array.from(fragment.childNodes).filter(
    (n) => n.nodeType === 1 || (n.nodeType === 3 && (n.textContent ?? '').trim() !== ''),
  )
  if (elements.length !== 1) return null
  const root = elements[0] as Element
  if (root.nodeType !== 1 || root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg') {
    return null
  }
  return root as SVGSVGElement
}

/** True when the text, ignoring a leading XML prolog and comments, starts with an `<svg` root. */
export function looksLikeSvgRoot(source: string): boolean {
  const stripped = source
    .replace(/^﻿/, '')
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .trimStart()
  return /^<svg[\s>]/i.test(stripped)
}

/** True when a link target is a web page or a mail address. */
function isWebOrMailHref(value: string): boolean {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(value.trim()).protocol)
  } catch {
    return false
  }
}

/**
 * Confine a Mermaid drawing's links and images, returning the markup
 * unchanged when it has neither to confine.
 *
 * - Every `<a>` whose `href` / `xlink:href` is a web or mail address opens in
 *   a new tab (`target="_blank" rel="noopener noreferrer"`), so a click never
 *   replaces the workspace; any other link target is removed.
 * - Every `<image>` whose source is not inline `data:` is removed: diagrams
 *   load nothing from elsewhere, as {@link sanitizeSvg} ensures for the rest.
 *
 * The markup is parsed as the page will parse it (HTML, which is how a
 * drawing is inserted), and, when changed, serialized as standalone SVG as
 * {@link sanitizeSvg} does. Throws when it is not one `<svg>` element.
 */
export function confineMermaidSvg(svg: string): string {
  const template = document.createElement('template')
  template.innerHTML = svg
  const elements = Array.from(template.content.children)
  const root = elements[0]
  if (elements.length !== 1 || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) {
    throw new Error('Mermaid produced no single <svg> drawing')
  }

  let changed = false
  for (const link of Array.from(root.querySelectorAll('a'))) {
    let external = false
    for (const name of ['href', 'xlink:href']) {
      const value = link.getAttribute(name)
      if (value === null) continue
      if (isWebOrMailHref(value)) {
        external = true
      } else {
        link.removeAttribute(name)
        changed = true
      }
    }
    if (external && (link.getAttribute('target') !== '_blank' || link.getAttribute('rel') !== 'noopener noreferrer')) {
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
      changed = true
    }
  }
  for (const image of Array.from(root.querySelectorAll('image'))) {
    const sources = ['href', 'xlink:href']
      .map((name) => image.getAttribute(name))
      .filter((value): value is string => value !== null)
    if (sources.length === 0 || sources.some((source) => !/^data:/i.test(source.trim()))) {
      image.remove()
      changed = true
    }
  }

  return changed ? new XMLSerializer().serializeToString(root) : svg
}
