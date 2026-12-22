/**
 * The layer ratchet (docs/developer/features/complete/refactor-4-17-layering.md §5.1–5.2;
 * "Layers" in docs/developer/rules/platform.md).
 *
 * `architecture/layers.json` puts every file of `lib/`, `app/`, `components/`,
 * `hooks/` and `web/` in one of six layers: core → data → domain → orchestration →
 * api → ui. Two rules hold for every import, whether static, `export … from`,
 * type-only, lazy `import()` or `require`:
 *
 *  1. it may not point to a higher layer;
 *  2. nothing outside `app/` imports from `app/`;
 *  3. nothing outside `web/` (the Angular app; 5.0 port, spec 2 §5.8), a root
 *     in the ui layer, imports from `web/`. There is no baseline for this one.
 *
 * `architecture/baseline.json` lists the debts measured when the ratchet
 * landed. It may only lose entries: a new debt fails here, and so does an entry
 * that no longer occurs. Static import cycles and lazy imports that would close
 * one are held the same way. The import graph comes from
 * `__tests__/helpers/import-graph.ts`.
 */

import { buildImportGraph, type ImportGraph, parseImports, resolveSpecifier } from '../../helpers/import-graph'
import {
  type Baseline,
  edgeKey,
  type FileEdge,
  layerResolver,
  type LayerMap,
  MAPPED_ROOTS,
  type Measurement,
  measure,
  readBaseline,
  readLayerMap,
} from '../../helpers/layer-map'

let map: LayerMap
let baseline: Baseline
let graph: ImportGraph
let measured: Measurement

beforeAll(() => {
  map = readLayerMap()
  baseline = readBaseline()
  graph = buildImportGraph(MAPPED_ROOTS)
  measured = measure(map, graph)
})

/** The first import site of an edge, for messages. */
function site(e: FileEdge): string {
  const first = graph.edges.find((x) => x.from === e.from && x.to === e.to)
  return first ? `${e.from}:${first.line}` : e.from
}

describe('the import graph', () => {
  it('covers the tree', () => {
    expect(graph.files.length).toBeGreaterThan(2500)
    expect(graph.files).toEqual(expect.arrayContaining(['lib/logger.ts', 'app/layout.tsx', 'components/ui/BaseModal.tsx']))
    expect(graph.edges.length).toBeGreaterThan(10000)
  })

  it('reads every import form and tells them apart', () => {
    const text = [
      "import a from '@/lib/a'",
      "import type { B } from './b'",
      "import { type C } from '../c'",
      "export { d } from '@/lib/d'",
      "export type { E } from '@/lib/e'",
      "const f = require('@/lib/f')",
      "type G = typeof import('@/lib/g')",
      "async function h() { await import('@/lib/h'); return require('@/lib/i') }",
      "import 'react'",
    ].join('\n')
    expect(parseImports('lib/x/y.ts', text).map((s) => `${s.kind} ${s.spec}`)).toEqual([
      'static @/lib/a',
      'type ./b',
      'type ../c',
      'static @/lib/d',
      'type @/lib/e',
      'static @/lib/f',
      'type @/lib/g',
      'lazy @/lib/h',
      'lazy @/lib/i',
      'static react',
    ])
  })
})

describe('architecture/layers.json', () => {
  it('names only known layers', () => {
    const known = new Set(map.layers)
    const unknown = [
      ...Object.keys(map.lib),
      ...map.pathRules.map((r) => r.layer),
      ...map.roots.map((r) => r.layer),
    ].filter((l) => !known.has(l))
    expect(unknown).toEqual([])
  })

  it('assigns every top-level lib/ entry exactly once', () => {
    const resolver = layerResolver(map)
    const unassigned = measured.libEntries.filter((entry) => !resolver.entryLayer.has(entry))
    const twice = resolver.duplicates.map((d) => `lib/${d.entry} is named under ${d.layers.join(' and ')}`)
    const message = [
      ...unassigned.map(
        (entry) =>
          `lib/${entry} has no layer: add it to "lib" in architecture/layers.json (rulings: refactor-4-17-layering.md §8)`,
      ),
      ...twice,
    ]
    expect(message).toEqual([])
  })

  it('names no lib/ entry that no longer exists', () => {
    const present = new Set(measured.libEntries)
    const stale = [...layerResolver(map).entryLayer.keys()]
      .filter((entry) => !present.has(entry))
      .map((entry) => `lib/${entry} no longer exists: delete it from architecture/layers.json`)
    expect(stale).toEqual([])
  })
})

describe('the layer rule', () => {
  it('adds no import that points to a higher layer', () => {
    const allowed = new Set(baseline.layer.map(edgeKey))
    const added = measured.layer
      .filter((e) => !allowed.has(edgeKey(e)))
      .map((e) => `${site(e)} (${e.fromLayer}) imports ${e.to} (${e.toLayer})`)
    expect(added).toEqual([])
  })

  it('has no baseline entry that no longer occurs', () => {
    const present = new Set(measured.layer.map((e) => `${edgeKey(e)} ${e.fromLayer} ${e.toLayer}`))
    const stale = baseline.layer
      .filter((e) => !present.has(`${edgeKey(e)} ${e.fromLayer} ${e.toLayer}`))
      .map((e) => `delete this line from "layer" in architecture/baseline.json: ${JSON.stringify(e)}`)
    expect(stale).toEqual([])
  })
})

describe('app/ is a leaf', () => {
  it('adds no import of app/ from outside app/', () => {
    const allowed = new Set(baseline.appLeaf.map(edgeKey))
    const added = measured.appLeaf
      .filter((e) => !allowed.has(edgeKey(e)))
      .map((e) => `${site(e)} imports ${e.to}; only app/ may import app/`)
    expect(added).toEqual([])
  })

  it('has no baseline entry that no longer occurs', () => {
    const present = new Set(measured.appLeaf.map(edgeKey))
    const stale = baseline.appLeaf
      .filter((e) => !present.has(edgeKey(e)))
      .map((e) => `delete this line from "appLeaf" in architecture/baseline.json: ${JSON.stringify(e)}`)
    expect(stale).toEqual([])
  })
})

describe('web/ is a leaf', () => {
  it('the Angular app is in the graph, in the ui layer', () => {
    expect(graph.files).toContain('web/src/app/app.ts')
    expect(layerResolver(map).layerOf('web/src/app/app.ts')).toBe('ui')
    expect(graph.edges.some((e) => e.from === 'web/src/app/workspace/session.ts' && e.to === 'lib/query/keys.ts')).toBe(true)
  })

  it('has no import of web/ from outside web/', () => {
    expect(measured.webLeaf.map((e) => `${site(e)} imports ${e.to}; only web/ may import web/`)).toEqual([])
  })

  it('catches a planted import of web/, by either spelling, and lets web/ import itself and lib/', () => {
    const files = {
      'lib/utils/planted-reader.ts': "import { x } from '@/web/src/app/planted/thing'\nexport const y = x\n",
      'components/planted/Card.tsx': "import { x } from '@web/planted/thing'\nexport const z = x\n",
      'web/src/app/planted/thing.ts': "import { keys } from '@/lib/utils/planted-keys'\nexport const x = keys\n",
      'web/src/app/planted/view.ts': "import { x } from './thing'\nimport { x as again } from '@web/planted/thing'\nexport const v = [x, again]\n",
      'lib/utils/planted-keys.ts': 'export const keys = 1\n',
    }
    const known = new Set(Object.keys(files))
    const planted: ImportGraph = { files: [...known], allFiles: [...known], edges: [] }
    for (const [from, text] of Object.entries(files)) {
      for (const found of parseImports(from, text)) {
        const to = resolveSpecifier(found.spec, from, known)
        if (to !== null) planted.edges.push({ from, to, kind: found.kind, line: found.line })
      }
    }
    const result = measure(map, planted)
    expect(result.webLeaf).toEqual([
      { from: 'components/planted/Card.tsx', to: 'web/src/app/planted/thing.ts' },
      { from: 'lib/utils/planted-reader.ts', to: 'web/src/app/planted/thing.ts' },
    ])
    // lib/ may not import the ui layer either, so the layer rule fails the first of them as well.
    expect(result.layer.map(edgeKey)).toEqual(['lib/utils/planted-reader.ts -> web/src/app/planted/thing.ts'])
  })
})

describe('static import cycles', () => {
  it('forms no cycle beyond the baseline', () => {
    const problems = measured.staticCycles
      .filter((cycle) => !baseline.staticCycles.some((known) => cycle.every((file) => known.includes(file))))
      .map((cycle) => `static import cycle not in the baseline (${cycle.length} files): ${cycle.join(', ')}`)
    expect(problems).toEqual([])
  })

  it('has no baseline cycle or member that is no longer in a cycle', () => {
    const inCycle = new Set(measured.staticCycles.flat())
    const stale: string[] = []
    for (const known of baseline.staticCycles) {
      const gone = known.filter((file) => !inCycle.has(file))
      if (gone.length === known.length) {
        stale.push(`delete this line from "staticCycles" in architecture/baseline.json: ${JSON.stringify(known)}`)
      } else if (gone.length > 0) {
        stale.push(`remove ${gone.join(', ')} from the "staticCycles" line starting ${known[0]}`)
      }
    }
    expect(stale).toEqual([])
  })
})

describe('lazy imports that close a static cycle', () => {
  const designed = () => new Set(map.lazyByDesign.map(edgeKey))
  const dodges = () => new Set(baseline.lazyCycleDodges.map(edgeKey))

  it('adds none outside lazyCycleDodges and lazyByDesign', () => {
    const listed = new Set([...designed(), ...dodges()])
    const added = measured.lazyCycleClosing
      .filter((e) => !listed.has(edgeKey(e)))
      .map(
        (e) =>
          `${site(e)} lazily imports ${e.to}, which statically imports its way back: break the cycle, or (if the laziness is the point) add it to "lazyByDesign" in architecture/layers.json with a reason`,
      )
    expect(added).toEqual([])
  })

  it('lists no edge in both places', () => {
    const both = [...designed()].filter((key) => dodges().has(key))
    expect(both).toEqual([])
  })

  it('has no entry that no longer closes a cycle', () => {
    const present = new Set(measured.lazyCycleClosing.map(edgeKey))
    const stale = [
      ...baseline.lazyCycleDodges
        .filter((e) => !present.has(edgeKey(e)))
        .map((e) => `delete this line from "lazyCycleDodges" in architecture/baseline.json: ${JSON.stringify(e)}`),
      ...map.lazyByDesign
        .filter((e) => !present.has(edgeKey(e)))
        .map((e) => `delete this line from "lazyByDesign" in architecture/layers.json: ${JSON.stringify(e)}`),
    ]
    expect(stale).toEqual([])
  })
})
