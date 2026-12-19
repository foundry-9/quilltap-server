/**
 * @jest-environment jsdom
 *
 * The diagram SVG sanitizer against a hostile corpus. Every ```svg block a
 * model writes, and every Graphviz drawing, passes through it before it is
 * inlined into the Salon.
 */

import { confineMermaidSvg, looksLikeSvgRoot, sanitizeSvg } from '@/components/chat/diagrams/sanitize-svg'

const wrap = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`

describe('sanitizeSvg', () => {
  it('keeps an ordinary drawing', () => {
    const out = sanitizeSvg(wrap('<circle cx="5" cy="5" r="4" fill="red" stroke="#333"/><text x="1" y="9">Hi</text>'))
    expect(out).not.toBeNull()
    expect(out).toContain('<circle')
    expect(out).toContain('fill="red"')
    expect(out).toContain('>Hi</text>')
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"')
  })

  it('strips <script>', () => {
    const out = sanitizeSvg(wrap('<script>alert(1)</script><rect width="2" height="2"/>'))
    expect(out).not.toMatch(/script/i)
    expect(out).toContain('<rect')
  })

  it('strips on* event handlers', () => {
    const out = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect onclick="alert(2)" width="2" height="2"/></svg>`)
    expect(out).not.toMatch(/onload|onclick|alert/i)
  })

  it('strips javascript: and other non-fragment hrefs', () => {
    const out = sanitizeSvg(wrap(
      '<a href="javascript:alert(1)"><rect width="1" height="1"/></a>' +
      '<a xlink:href="https://example.com/x"><rect width="1" height="1"/></a>',
    ))
    expect(out).not.toMatch(/javascript:|example\.com/i)
  })

  it('keeps fragment references', () => {
    const out = sanitizeSvg(wrap('<defs><circle id="dot" r="1"/></defs><use href="#dot"/>'))
    expect(out).toContain('href="#dot"')
  })

  it('strips an external <use href>', () => {
    const out = sanitizeSvg(wrap('<use href="https://evil.example/sprite.svg#x"/>'))
    expect(out).not.toMatch(/evil\.example/)
  })

  it('strips <foreignObject>', () => {
    const out = sanitizeSvg(wrap('<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject>'))
    expect(out).not.toMatch(/foreignObject|<div/i)
  })

  it('strips <style>, which would style the whole page', () => {
    const out = sanitizeSvg(wrap('<style>body { display: none }</style><rect width="1" height="1"/>'))
    expect(out).not.toMatch(/<style|display: none/)
  })

  it('strips <image>, so a photo cannot slip past the Salon Images quick-hide', () => {
    const out = sanitizeSvg(wrap('<image href="https://example.com/photo.jpg" width="5" height="5"/>'))
    expect(out).not.toMatch(/<image|photo\.jpg/)
  })

  it('drops attributes that fetch an external url(), keeps url(#fragment)', () => {
    const out = sanitizeSvg(wrap(
      '<rect width="1" height="1" fill="url(https://evil.example/p.svg#g)"/>' +
      '<rect width="1" height="1" style="fill: url(\'//evil.example/x\')"/>' +
      '<rect width="1" height="1" fill="url(#grad)"/>',
    ))
    expect(out).not.toMatch(/evil\.example/)
    expect(out).toContain('url(#grad)')
  })

  it('returns null when nothing that is an <svg> remains', () => {
    expect(sanitizeSvg('<div>not a drawing</div>')).toBeNull()
    expect(sanitizeSvg('just words')).toBeNull()
    expect(sanitizeSvg('')).toBeNull()
  })

  it('returns null for two sibling roots', () => {
    expect(sanitizeSvg(`${wrap('<rect/>')}${wrap('<rect/>')}`)).toBeNull()
  })
})

describe('sanitizeSvg: styles are limited to drawing properties', () => {
  it('drops layout properties from the root <svg> style, keeping its drawing ones', () => {
    const out = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" ' +
      'style="position:fixed;inset:0;z-index:2147483647;width:100vw !important;height:100vh !important;background:#fff;font-family:serif">' +
      '<rect width="1" height="1"/></svg>',
    )
    expect(out).not.toMatch(/position|inset|z-index|100vw|100vh|important/)
    expect(out).toContain('style="background:#fff;font-family:serif"')
  })

  it('drops the root <svg> class and transform', () => {
    const out = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" class="fixed inset-0" transform="scale(40)"><rect width="1" height="1"/></svg>',
    )
    expect(out).not.toMatch(/class=|transform=|inset-0/)
  })

  it('keeps drawing declarations on an inner element and drops !important and layout', () => {
    const out = sanitizeSvg(wrap(
      '<rect width="1" height="1" style="fill: #c00 !important; stroke:rgb(0, 0, 0); position:absolute; top:0; transform: rotate(45deg)"/>',
    ))
    expect(out).toContain('style="fill:#c00;stroke:rgb(0, 0, 0);transform:rotate(45deg)"')
  })

  it('drops a style with nothing drawable left', () => {
    const out = sanitizeSvg(wrap('<rect width="1" height="1" style="position:fixed;left:0"/>'))
    expect(out).not.toMatch(/style=/)
  })

  it('keeps a quoted font family with a semicolon inside it', () => {
    const out = sanitizeSvg(wrap('<text style="font-family:\'A;B\', serif;font-size:4px">Hi</text>'))
    expect(out).toContain('font-family:\'A;B\', serif;font-size:4px')
  })
})

describe('sanitizeSvg: diagrams load nothing from elsewhere', () => {
  it('drops escaped url() in a style or a presentation attribute', () => {
    const out = sanitizeSvg(wrap(
      '<rect width="1" height="1" style="fill:u\\72l(https://elsewhere.example/a.png)"/>' +
      '<rect width="1" height="1" fill="u\\72l(https://elsewhere.example/b.png)"/>' +
      '<rect width="1" height="1" stroke="\\75 rl(https://elsewhere.example/c.png)"/>',
    ))
    expect(out).not.toMatch(/elsewhere\.example|\\/)
  })

  it('drops image-set() and other functions outside the allowlist', () => {
    const out = sanitizeSvg(wrap(
      '<rect width="1" height="1" style="fill:image-set(&quot;https://elsewhere.example/d.png&quot; 1x)"/>' +
      '<rect width="1" height="1" fill="-webkit-image-set(\'https://elsewhere.example/e.png\' 1x)"/>' +
      '<rect width="1" height="1" filter="src(\'https://elsewhere.example/f.png\')"/>',
    ))
    expect(out).not.toMatch(/elsewhere\.example|image-set|src\(/)
  })

  it('drops a url() that a line break frees from a quoted string', () => {
    const out = sanitizeSvg(wrap(
      '<text style="font-family:\'a&#10;;fill:url(https://elsewhere.example/g.png)">x</text>',
    ))
    expect(out).not.toMatch(/elsewhere\.example/)
  })

  it('keeps in-document url(#id) references in attributes and styles', () => {
    const out = sanitizeSvg(wrap(
      '<rect width="1" height="1" fill="url(#g)" clip-path="url(\'#c\')" style="stroke:url(&quot;#s&quot;);filter:url(#f)"/>',
    ))
    expect(out).toContain('fill="url(#g)"')
    expect(out).toContain('clip-path="url(\'#c\')"')
    expect(out).toContain('stroke:url(&quot;#s&quot;);filter:url(#f)')
  })
})

describe('sanitizeSvg: ordinary drawings are unchanged', () => {
  const DRAWING =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
    '<defs>' +
    '<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1" gradientTransform="rotate(10)">' +
    '<stop offset="0" stop-color="#9cf"/><stop offset="1" style="stop-color:hsl(210, 60%, 40%);stop-opacity:0.8"/>' +
    '</linearGradient>' +
    '<marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
    '<path d="M 0 0 L 10 5 L 0 10 z"/></marker>' +
    '<clipPath id="frame"><circle cx="50" cy="50" r="40"/></clipPath>' +
    '<filter id="soft"><feGaussianBlur stdDeviation="1"/></filter>' +
    '</defs>' +
    '<g transform="translate(10, 5) scale(0.9) rotate(-5 50 50) skewX(2) matrix(1 0 0 1 0 0)" clip-path="url(#frame)">' +
    '<rect width="100" height="100" fill="url(#sky)" filter="url(#soft)"/>' +
    '<line x1="10" y1="90" x2="90" y2="10" stroke="#333" stroke-width="2" marker-end="url(#arrow)"/>' +
    '<text x="50" y="50" text-anchor="middle" font-family="Georgia, \'Times New Roman\', serif" ' +
    'style="font-size:8px;font-weight:bold;fill:var(--ink, #222);letter-spacing:calc(1px + 0.1em)">Harbour</text>' +
    '</g></svg>'

  it('keeps gradients, markers, clip paths, filters, transforms and text styling', () => {
    const out = sanitizeSvg(DRAWING)!
    for (const kept of [
      'gradientTransform="rotate(10)"',
      'style="stop-color:hsl(210, 60%, 40%);stop-opacity:0.8"',
      'orient="auto-start-reverse"',
      'transform="translate(10, 5) scale(0.9) rotate(-5 50 50) skewX(2) matrix(1 0 0 1 0 0)"',
      'clip-path="url(#frame)"',
      'fill="url(#sky)"',
      'filter="url(#soft)"',
      'marker-end="url(#arrow)"',
      'font-family="Georgia, \'Times New Roman\', serif"',
      'style="font-size:8px;font-weight:bold;fill:var(--ink, #222);letter-spacing:calc(1px + 0.1em)"',
      '>Harbour</text>',
    ]) {
      expect(out).toContain(kept)
    }
  })

  it('keeps Graphviz-style markup: classes and titles below the root', () => {
    const out = sanitizeSvg(wrap(
      '<g class="graph" transform="scale(1 1) rotate(0) translate(4 112)"><title>G (main)</title>' +
      '<g class="node"><a xlink:title="f(x)"><ellipse fill="none" stroke="black" rx="27" ry="18"/></a></g></g>',
    ))
    expect(out).toContain('class="graph"')
    expect(out).toContain('class="node"')
    expect(out).toContain('transform="scale(1 1) rotate(0) translate(4 112)"')
    expect(out).toMatch(/:title="f\(x\)"/)
    expect(out).toContain('<title>G (main)</title>')
  })
})

describe('confineMermaidSvg', () => {
  const mermaidSvg = (inner: string) =>
    `<svg id="qt-mermaid-1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 50" style="max-width: 100px;">${inner}</svg>`

  it('returns an ordinary flowchart unchanged', () => {
    const svg = mermaidSvg('<g class="node"><rect x="0" y="0" width="40" height="20"/><text>Open</text></g>')
    expect(confineMermaidSvg(svg)).toBe(svg)
  })

  it('opens a web or mail link in a new tab and keeps it', () => {
    const out = confineMermaidSvg(mermaidSvg(
      '<a href="https://example.org/"><g class="node"><text>Open</text></g></a>' +
      '<a xlink:href="mailto:someone@example.org"><text>Write</text></a>',
    ))
    const doc = new DOMParser().parseFromString(out, 'image/svg+xml')
    const links = Array.from(doc.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'a'))
    expect(links).toHaveLength(2)
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }
    expect(links[0].getAttribute('href')).toBe('https://example.org/')
    expect(links[1].getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('mailto:someone@example.org')
    expect(out).toContain('<text>Open</text>')
  })

  it('removes a link target that is not a web or mail address', () => {
    const out = confineMermaidSvg(mermaidSvg(
      '<a href="about:blank"><text>One</text></a><a xlink:href="/salon"><text>Two</text></a>',
    ))
    expect(out).not.toMatch(/about:blank|\/salon|target=/)
    expect(out).toContain('<text>One</text>')
    expect(out).toContain('<text>Two</text>')
  })

  it('removes an image that is not inline data, keeping an inline one', () => {
    const out = confineMermaidSvg(mermaidSvg(
      '<image href="https://elsewhere.example/t.png" width="80" height="80"/>' +
      '<image xlink:href="//elsewhere.example/u.png" width="80" height="80"/>' +
      '<image href="data:image/png;base64,iVBORw0KGgo=" width="8" height="8"/>' +
      '<text>label</text>',
    ))
    expect(out).not.toMatch(/elsewhere\.example/)
    expect(out).toContain('data:image/png;base64,iVBORw0KGgo=')
    expect(out).toContain('<text>label</text>')
  })

  it('throws when the markup is not one <svg>', () => {
    expect(() => confineMermaidSvg('<div>nope</div>')).toThrow(/single <svg>/)
  })
})

describe('looksLikeSvgRoot', () => {
  it('accepts an <svg> root, with or without a prolog', () => {
    expect(looksLikeSvgRoot('<svg viewBox="0 0 1 1"></svg>')).toBe(true)
    expect(looksLikeSvgRoot('<?xml version="1.0"?>\n<!-- drawn -->\n<svg></svg>')).toBe(true)
  })

  it('refuses anything else at the root', () => {
    expect(looksLikeSvgRoot('<div><svg></svg></div>')).toBe(false)
    expect(looksLikeSvgRoot('<svgfoo/>')).toBe(false)
    expect(looksLikeSvgRoot('hello')).toBe(false)
  })
})
