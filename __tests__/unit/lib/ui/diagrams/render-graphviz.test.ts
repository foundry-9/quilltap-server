/**
 * @jest-environment jsdom
 */
/**
 * The Graphviz renderer: black-on-white defaults follow the theme, named
 * colours stay, the drawing is sanitized, and a failed hand-drawn sketch still
 * shows the clean drawing. The two engines (WASM Graphviz, and svg2roughjs,
 * which needs real layout) are stood in for.
 */

import { renderGraphviz } from '@/lib/ui/diagrams/render-graphviz'

const mockDot = jest.fn()
const mockLoad = jest.fn()
jest.mock('@hpcc-js/wasm-graphviz', () => ({ Graphviz: { load: () => mockLoad() } }))

const mockSketch = jest.fn()
let sketcher: any
jest.mock('svg2roughjs', () => ({
  OutputType: { SVG: 'svg' },
  Svg2Roughjs: class {
    constructor(public output: HTMLElement) {
      sketcher = this
    }
    sketch() {
      return mockSketch(sketcher)
    }
  },
}))

const drawing = (page = 'white') =>
  `<svg xmlns="http://www.w3.org/2000/svg"><g class="graph">` +
  `<polygon fill="${page}" stroke="none" points="0,0 1,1"/>` +
  `<ellipse fill="none" stroke="black" cx="1" cy="1" rx="1" ry="1"/>` +
  `<ellipse fill="#000000" stroke="#000000" cx="2" cy="2" rx="1" ry="1"/>` +
  `<polygon fill="black" stroke="red" points="0,0 2,2"/>` +
  `<text x="0" y="0">plain</text><text x="0" y="1" fill="blue">named</text>` +
  `<a href="https://example.test/"><text x="0" y="2">link</text></a>` +
  `</g></svg>`

const parse = (markup: string) => new DOMParser().parseFromString(markup, 'image/svg+xml')
let host: HTMLElement
const render = (style: 'clean' | 'handDrawn', source = 'digraph { a -> b }') => renderGraphviz(source, { style, host })

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  mockLoad.mockReset().mockResolvedValue({ dot: mockDot })
  mockDot.mockReset().mockImplementation(() => drawing())
  mockSketch.mockReset()
})
afterEach(() => host.remove())

describe('renderGraphviz', () => {
  // First: a loaded engine is kept for the life of the module.
  it('tries the engine again after a failed load', async () => {
    mockLoad.mockRejectedValueOnce(new Error('no wasm'))
    await expect(render('clean')).rejects.toThrow('no wasm')
    await expect(render('clean')).resolves.toHaveProperty('svg')
  })

  it('draws the source and points Graphviz’s defaults at the theme', async () => {
    const svg = parse((await render('clean')).svg)
    expect(mockDot).toHaveBeenCalledWith('digraph { a -> b }', 'svg')
    const [plainRing, solid] = Array.from(svg.querySelectorAll('ellipse'))
    expect(plainRing.getAttribute('stroke')).toBe('currentColor')
    expect(solid.getAttribute('fill')).toBe('currentColor')
    expect(solid.getAttribute('stroke')).toBe('currentColor')
    const [page, arrow] = Array.from(svg.querySelectorAll('polygon'))
    expect(page.getAttribute('fill')).toBe('none')
    expect(arrow.getAttribute('fill')).toBe('currentColor')
    expect(arrow.getAttribute('stroke')).toBe('red')
    const [plain, named] = Array.from(svg.querySelectorAll('text'))
    expect(plain.getAttribute('fill')).toBe('currentColor')
    expect(named.getAttribute('fill')).toBe('blue')
    expect(svg.querySelector('a')?.getAttribute('href') ?? null).toBeNull()
  })

  it('keeps a page the source coloured', async () => {
    mockDot.mockImplementation(() => drawing('lightyellow'))
    const svg = parse((await render('clean')).svg)
    expect(svg.querySelector('polygon')?.getAttribute('fill')).toBe('lightyellow')
  })

  it('refuses output that is not a drawing', async () => {
    mockDot.mockImplementation(() => '<p>nothing</p>')
    await expect(render('clean')).rejects.toThrow('Graphviz produced no drawable SVG')
  })

  it('passes on Graphviz’s own syntax message', async () => {
    mockDot.mockImplementation(() => {
      throw new Error('syntax error in line 1')
    })
    await expect(render('clean')).rejects.toThrow('syntax error in line 1')
  })

  it('does not sketch a clean drawing', async () => {
    await render('clean')
    expect(mockSketch).not.toHaveBeenCalled()
  })

  it('sketches a hand-drawn one, attached offscreen in the host and seeded from the source', async () => {
    const seen: Array<{ seed: number; attached: boolean }> = []
    mockSketch.mockImplementation(async (s) => {
      seen.push({ seed: s.seed, attached: host.contains(s.svg) })
      const out = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      out.setAttribute('data-sketched', 'yes')
      return out
    })
    const { svg } = await render('handDrawn')
    expect(svg).toContain('data-sketched="yes"')
    expect(host.childElementCount).toBe(0)
    await render('handDrawn')
    await render('handDrawn', 'digraph { c }')
    expect(seen[0].attached).toBe(true)
    expect(seen[1].seed).toBe(seen[0].seed)
    expect(seen[2].seed).not.toBe(seen[0].seed)
  })

  it.each([
    ['the sketch throws', async () => Promise.reject(new Error('no getBBox'))],
    ['the sketch yields nothing', async () => null],
    ['the sketch yields something else', async () => document.createElement('div')],
  ])('shows the clean drawing when %s', async (_why, result) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const clean = (await render('clean')).svg
    mockSketch.mockImplementation(result)
    await expect(render('handDrawn')).resolves.toEqual({ svg: clean })
    expect(warn).toHaveBeenCalled()
    expect(host.childElementCount).toBe(0)
    warn.mockRestore()
  })
})
