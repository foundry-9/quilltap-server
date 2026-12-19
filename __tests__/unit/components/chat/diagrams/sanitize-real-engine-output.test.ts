/**
 * @jest-environment jsdom
 *
 * The diagram sanitizer against what the two engines really draw. The
 * hostile corpus in `sanitize-svg.test.ts` proves what the sanitizer takes
 * away; this proves what it leaves: a typical Graphviz drawing passes through
 * `sanitizeSvgElement` (the renderer's call) keeping every element and every
 * attribute it draws with, and a typical Mermaid drawing passes through
 * `confineMermaidSvg` unchanged.
 *
 * The drawings are made here, by the installed engines, not copied in by
 * hand: both are ESM (and Graphviz is WASM), so a plain Node child process
 * renders them, and a version update that starts drawing with something the
 * allowlists refuse fails this test.
 */

import { execFileSync } from 'node:child_process'
import { confineMermaidSvg, sanitizeSvgElement } from '@/components/chat/diagrams/sanitize-svg'

/** A DOT graph using what models reach for: clusters, fills, gradients, fonts, dashes, arrowheads, HTML labels. */
const DOT_SOURCE = `digraph G {
  rankdir=LR; fontname="Helvetica";
  node [shape=box, style="rounded,filled", fillcolor="#fde68a", fontname="Helvetica", fontcolor="#1f2937"];
  edge [color="#2563eb", penwidth=2, arrowhead=vee];
  subgraph cluster_kitchen {
    label="Kitchen"; style=filled; fillcolor=lightgrey; color=gray40;
    kettle [label="Fill the kettle"];
    boil [shape=diamond, fillcolor="red:yellow", gradientangle=90, label="Boiled?"];
  }
  pour [shape=ellipse, style=dashed, color=darkgreen, label=<<b>Pour</b> <i>slowly</i>>];
  cup [shape=cylinder, style="filled", fillcolor="lightblue:white", label="Cup"];
  kettle -> boil;
  boil -> pour [label="yes", style=dashed, fontcolor=red];
  boil -> kettle [label="no", style=dotted, dir=both, arrowtail=odot];
  pour -> cup [arrowhead=diamond, color="#7c3aed", fontname="Courier", label="into"];
}`

const MERMAID_FLOWCHART = [
  'flowchart TD',
  '  A[Fill the kettle] --> B{Boiled?}',
  '  B -->|yes| C([Pour slowly])',
  '  B -.->|no| A',
  '  C ==> D[(Cup)]',
  '  subgraph Kitchen',
  '    A',
  '    B',
  '  end',
  '  classDef warm fill:#fde68a,stroke:#b45309,stroke-width:2px',
  '  class C warm',
].join('\n')

const MERMAID_SEQUENCE = [
  'sequenceDiagram',
  '  participant Ada',
  '  participant Barnaby',
  '  Ada->>Barnaby: Is the kettle on?',
  '  Barnaby-->>Ada: Boiling',
  '  Note right of Barnaby: Tea soon',
  '  loop Every minute',
  '    Ada->>Barnaby: Now?',
  '  end',
].join('\n')

/**
 * Renders in a child Node process, from the repository root so the packages
 * resolve. Mermaid's config is the renderer's (`render-mermaid.ts`) minus the
 * theme palette, which only changes colour values.
 */
const ENGINE_SCRIPT = `
import { Graphviz } from '@hpcc-js/wasm-graphviz'
import mermaid from 'mermaid'
import { handDrawn } from '@mermaid-js/plugin-hand-drawn'
const input = JSON.parse(process.argv[1])
const out = {}
const graphviz = await Graphviz.load()
out.graphviz = graphviz.dot(input.dot, 'svg')
await mermaid.registerPlugins([handDrawn])
const base = { startOnLoad: false, securityLevel: 'strict', output: { cssVariables: false }, theme: 'base' }
let n = 0
for (const [name, source, hand] of [
  ['flowchart', input.flowchart, false],
  ['flowchartHandDrawn', input.flowchart, true],
  ['sequence', input.sequence, false],
]) {
  mermaid.initialize({ ...base, handDrawn: hand, handDrawnSeed: 7 })
  await mermaid.parse(source)
  out[name] = (await mermaid.render('qt-mermaid-' + ++n, source)).svg
}
process.stdout.write(JSON.stringify(out))
`

interface EngineOutput {
  graphviz: string
  flowchart: string
  flowchartHandDrawn: string
  sequence: string
}

let drawn: EngineOutput

beforeAll(() => {
  const stdout = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', ENGINE_SCRIPT, JSON.stringify({ dot: DOT_SOURCE, flowchart: MERMAID_FLOWCHART, sequence: MERMAID_SEQUENCE })],
    { cwd: process.cwd(), encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024 },
  )
  drawn = JSON.parse(stdout) as EngineOutput
}, 90_000)

/** The `style` attribute as a property → value map, ignoring spacing and the trailing `;`. */
function declarations(style: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of style.split(';')) {
    const colon = part.indexOf(':')
    if (colon < 0) continue
    out[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim()
  }
  return out
}

/** Every attribute of an element, `style` broken into declarations. */
function attributesOf(el: Element): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const attr of Array.from(el.attributes)) {
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue
    out[attr.name] = attr.name === 'style' ? declarations(attr.value) : attr.value
  }
  return out
}

describe('real Graphviz output through sanitizeSvgElement', () => {
  it('is drawn with the things the allowlists must keep', () => {
    // A guard on the fixture itself: if Graphviz stops drawing any of these,
    // the comparison below no longer covers them.
    const raw = drawn.graphviz
    for (const needle of [
      '<linearGradient', 'fill="url(#', 'style="stop-color:', 'stroke-dasharray=', 'stroke-width=',
      'font-family=', 'font-size=', 'font-weight="bold"', 'font-style="italic"', 'text-anchor=',
      'transform="scale(', '<ellipse', '<polygon', '<path', '<title>',
    ]) {
      expect(raw).toContain(needle)
    }
  })

  it('keeps every element and every attribute it draws with', () => {
    const before = new DOMParser().parseFromString(drawn.graphviz, 'image/svg+xml').documentElement
    expect(before.localName).toBe('svg')
    const after = sanitizeSvgElement(drawn.graphviz)
    expect(after).not.toBeNull()

    const beforeElements = [before, ...Array.from(before.querySelectorAll('*'))]
    const afterElements = [after!, ...Array.from(after!.querySelectorAll('*'))]
    expect(afterElements.map((el) => el.localName)).toEqual(beforeElements.map((el) => el.localName))
    beforeElements.forEach((el, i) => {
      expect({ element: el.localName, index: i, attributes: attributesOf(afterElements[i]) })
        .toEqual({ element: el.localName, index: i, attributes: attributesOf(el) })
    })
    expect(after!.textContent).toBe(before.textContent)
  })
})

describe('real Mermaid output through confineMermaidSvg', () => {
  it.each([
    ['a flowchart', 'flowchart'],
    ['a hand-drawn flowchart', 'flowchartHandDrawn'],
    ['a sequence diagram', 'sequence'],
  ] as const)('returns %s exactly as Mermaid drew it', (_label, key) => {
    const svg = drawn[key]
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toMatch(/<(path|rect|polygon)\b/)
    expect(confineMermaidSvg(svg)).toBe(svg)
  })

  it('draws the class styling it was given', () => {
    // The flowchart's classDef must reach the drawing for the check above to
    // cover a styled node, not only the theme's.
    expect(drawn.flowchart.toLowerCase()).toContain('#fde68a')
  })
})
