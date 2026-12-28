/**
 * The layer ratchet (docs/developer/features/complete/refactor-4-17-layering.md §5.1–5.2;
 * "Layers" in docs/developer/rules/platform.md).
 *
 * `architecture/layers.json` puts every file of `lib/`, `server/` and `web/`
 * in one of six layers: core → data → domain → orchestration →
 * api → ui. Two rules hold for every import, whether static, `export … from`,
 * type-only, lazy `import()` or `require`:
 *
 *  1. it may not point to a higher layer;
 *  2. nothing outside `web/` (the Angular app), a root
 *     in the ui layer, imports from `web/`. There is no baseline for this one.
 *
 * `architecture/baseline.json` lists the debts measured when the ratchet
 * landed. It may only lose entries: a new debt fails here, and so does an entry
 * that no longer occurs. Static import cycles and lazy imports that would close
 * one are held the same way. A path rule for one file has no baseline: it gives
 * a reason, and its file imports nothing above the layer it names. The import graph comes from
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
  unearnedPathRules,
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
    expect(graph.files).toEqual(expect.arrayContaining(['lib/logger.ts', 'server/app.ts', 'web/src/app/ui/modal.ts']))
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
      "import 'zod'",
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
      'static zod',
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

describe('a path rule for one file is earned', () => {
  const plant = (rule: { glob?: string; layer?: string; reason?: string }, text = 'export const x = 1\n') => {
    const files: Record<string, string> = {
      'lib/chat/planted-leaf.ts': text,
      'lib/schemas/planted.ts': 'export const s = 1\n',
      'lib/utils/planted.ts': 'export const u = 1\n',
      'lib/chat/planted-heavy.ts': "import { s } from '@/lib/schemas/planted'\nexport const h = s\n",
    }
    const known = new Set(Object.keys(files))
    const planted: ImportGraph = { files: [...known], allFiles: [...known], edges: [] }
    for (const [from, source] of Object.entries(files)) {
      for (const found of parseImports(from, source)) {
        const to = resolveSpecifier(found.spec, from, known)
        if (to !== null) planted.edges.push({ from, to, kind: found.kind, line: found.line })
      }
    }
    const pathRules = [{ glob: 'lib/chat/planted-leaf.ts', layer: 'data', reason: 'constants the schemas read', ...rule }]
    return unearnedPathRules({ ...map, pathRules }, planted)
  }

  it('each gives a reason, names a file, and imports nothing above its layer', () => {
    expect(map.pathRules.filter((r) => !r.glob.includes('*')).length).toBeGreaterThan(0)
    expect(unearnedPathRules(map, graph)).toEqual([])
  })

  it.each([
    ['static', "import { h } from './planted-heavy'\nexport const x = h\n"],
    ['re-export', "export { h } from './planted-heavy'\n"],
    ['type-only', "import type { h } from './planted-heavy'\nexport type X = typeof h\n"],
    ['lazy', "export const x = () => import('@/lib/chat/planted-heavy')\n"],
  ])('catches a planted rule whose file imports upward (%s)', (_kind, text) => {
    expect(plant({}, text)).toEqual([
      'lib/chat/planted-leaf.ts is data by path rule but imports lib/chat/planted-heavy.ts (orchestration): remove the import, or the rule',
    ])
  })

  it('lets the file import its own layer and lower ones', () => {
    const text = "import { s } from '@/lib/schemas/planted'\nimport { u } from '@/lib/utils/planted'\nexport const x = [s, u]\n"
    expect(plant({}, text)).toEqual([])
    expect(plant({ layer: 'core' }, text)).toEqual([
      'lib/chat/planted-leaf.ts is core by path rule but imports lib/schemas/planted.ts (data): remove the import, or the rule',
    ])
  })

  it('catches a rule with no reason, with one that says nothing, and for a file that is gone', () => {
    const needsReason = [expect.stringContaining('the path rule for lib/chat/planted-leaf.ts needs a "reason"')]
    expect(plant({ reason: undefined })).toEqual(needsReason)
    expect(plant({ reason: '  leaf file ' })).toEqual(needsReason)
    expect(plant({ glob: 'lib/chat/planted-gone.ts' })).toEqual([
      'the path rule for lib/chat/planted-gone.ts names no file: correct the path or delete the rule',
    ])
  })

  it('asks nothing of a rule for a directory or a naming pattern', () => {
    expect(plant({ glob: 'lib/chat/**', reason: undefined }, "export { h } from './planted-heavy'\n")).toEqual([])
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

describe('web/ is a leaf', () => {
  it('the Angular app is in the graph, in the ui layer', () => {
    expect(graph.files).toContain('web/src/app/app.ts')
    expect(layerResolver(map).layerOf('web/src/app/app.ts')).toBe('ui')
    expect(graph.edges.some((e) => e.from === 'web/src/app/workspace/footer.ts' && e.to === 'lib/query/keys.ts')).toBe(true)
  })

  it('has no import of web/ from outside web/', () => {
    expect(measured.webLeaf.map((e) => `${site(e)} imports ${e.to}; only web/ may import web/`)).toEqual([])
  })

  it('catches a planted import of web/, by either spelling, and lets web/ import itself and lib/', () => {
    const files = {
      'lib/utils/planted-reader.ts': "import { x } from '@/web/src/app/planted/thing'\nexport const y = x\n",
      'server/planted/card.ts': "import { x } from '@web/planted/thing'\nexport const z = x\n",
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
      { from: 'lib/utils/planted-reader.ts', to: 'web/src/app/planted/thing.ts' },
      { from: 'server/planted/card.ts', to: 'web/src/app/planted/thing.ts' },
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
