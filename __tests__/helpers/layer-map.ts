/**
 * The layer map (`architecture/layers.json`) and what the import graph says
 * about it. Shared by `__tests__/unit/architecture/layering.test.ts`, which
 * compares the measurement with `architecture/baseline.json`; `eslint.config.mjs`
 * reads the same two JSON files.
 *
 * Spec: docs/developer/features/complete/refactor-4-17-layering.md §5.1–5.2.
 */

import fs from 'node:fs'
import path from 'node:path'

import { type ImportGraph, reachableFrom, stronglyConnectedComponents } from './import-graph'
import { REPO_ROOT } from './source-tree'

export interface LayerMap {
  layers: string[]
  pathRules: { glob: string; layer: string }[]
  lib: Record<string, string[]>
  roots: { glob: string; layer: string }[]
  lazyByDesign: LazyEdge[]
}

export interface LayerEdge {
  from: string
  to: string
  fromLayer: string
  toLayer: string
}

export interface FileEdge {
  from: string
  to: string
}

export interface LazyEdge extends FileEdge {
  reason?: string
}

export interface Baseline {
  layer: LayerEdge[]
  appLeaf: FileEdge[]
  staticCycles: string[][]
  lazyCycleDodges: FileEdge[]
}

/** The roots the map covers; everything else is unchecked in both directions. */
export const MAPPED_ROOTS = ['lib', 'app', 'components', 'hooks', 'server'] as const

/**
 * Files outside app/ that may import app/api/. The generated route table loads
 * every route module, and the routes stay under app/api until the 5.0 port's
 * V3 moves them to server/routes (docs/developer/features/v5-0-server.md §6);
 * this entry goes with that move.
 */
const APP_LEAF_EXEMPT: ReadonlySet<string> = new Set(['server/http/route-table.generated.ts'])

export const LAYERS_PATH = path.join(REPO_ROOT, 'architecture', 'layers.json')
export const BASELINE_PATH = path.join(REPO_ROOT, 'architecture', 'baseline.json')

export function readLayerMap(): LayerMap {
  return JSON.parse(fs.readFileSync(LAYERS_PATH, 'utf8')) as LayerMap
}

export function readBaseline(): Baseline {
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as Baseline
}

/** A path glob (`**`, `*`) as an anchored regular expression; the same subset ESLint's `files` reads. */
export function globToRegExp(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        out += '(?:.*/)?'
        i += 2
      } else {
        out += '.*'
        i += 1
      }
    } else if (c === '*') {
      out += '[^/]*'
    } else {
      out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

/** The top-level `lib/` entry a file belongs to: a directory name, or a loose file's name with its extension. */
export function libEntryOf(rel: string): string | null {
  const parts = rel.split('/')
  if (parts[0] !== 'lib' || parts.length < 2) return null
  return parts[1]
}

export interface LayerResolver {
  layerOf(rel: string): string | null
  rank(layer: string): number
  /** Entries named more than once, with every layer that names them. */
  duplicates: { entry: string; layers: string[] }[]
  entryLayer: ReadonlyMap<string, string>
}

export function layerResolver(map: LayerMap): LayerResolver {
  const rules = map.pathRules.map((r) => ({ re: globToRegExp(r.glob), layer: r.layer }))
  const roots = map.roots.map((r) => ({ re: globToRegExp(r.glob), layer: r.layer }))
  const entryLayer = new Map<string, string>()
  const named = new Map<string, string[]>()
  for (const [layer, entries] of Object.entries(map.lib)) {
    for (const entry of entries) {
      entryLayer.set(entry, layer)
      named.set(entry, [...(named.get(entry) ?? []), layer])
    }
  }
  const duplicates = [...named.entries()]
    .filter(([, layers]) => layers.length > 1)
    .map(([entry, layers]) => ({ entry, layers }))
  const ranks = new Map(map.layers.map((l, i) => [l, i]))
  return {
    entryLayer,
    duplicates,
    rank: (layer) => ranks.get(layer) ?? -1,
    layerOf(rel) {
      for (const r of rules) if (r.re.test(rel)) return r.layer
      const entry = libEntryOf(rel)
      if (entry !== null) return entryLayer.get(entry) ?? null
      for (const r of roots) if (r.re.test(rel)) return r.layer
      return null
    },
  }
}

export interface Measurement extends Baseline {
  /** Lazy edges that would close a static cycle if hoisted, `lazyByDesign` included. */
  lazyCycleClosing: FileEdge[]
  /** Top-level `lib/` entries that hold any file an import could reach. */
  libEntries: string[]
}

const byEdge = (a: FileEdge, b: FileEdge) =>
  a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0

function uniqueEdges<T extends FileEdge>(edges: T[]): T[] {
  const seen = new Map<string, T>()
  for (const e of edges) seen.set(`${e.from}\0${e.to}`, e)
  return [...seen.values()].sort(byEdge)
}

export function edgeKey(e: FileEdge): string {
  return `${e.from} -> ${e.to}`
}

/** Everything the baseline records, measured from `graph`. Lazy edges are not filtered by `lazyByDesign` here. */
export function measure(map: LayerMap, graph: ImportGraph): Measurement {
  const resolver = layerResolver(map)

  const layer: LayerEdge[] = []
  const appLeaf: FileEdge[] = []
  for (const e of graph.edges) {
    const fromLayer = resolver.layerOf(e.from)
    const toLayer = resolver.layerOf(e.to)
    if (fromLayer !== null && toLayer !== null && resolver.rank(toLayer) > resolver.rank(fromLayer)) {
      layer.push({ from: e.from, to: e.to, fromLayer, toLayer })
    }
    if (e.to.startsWith('app/') && !e.from.startsWith('app/') && !(APP_LEAF_EXEMPT.has(e.from) && e.to.startsWith('app/api/'))) {
      appLeaf.push({ from: e.from, to: e.to })
    }
  }

  const staticAdjacency = new Map<string, string[]>()
  for (const e of graph.edges) {
    if (e.kind !== 'static') continue
    const out = staticAdjacency.get(e.from) ?? []
    if (!out.includes(e.to)) out.push(e.to)
    staticAdjacency.set(e.from, out)
  }
  const staticCycles = stronglyConnectedComponents(graph.files, staticAdjacency)

  const reach = new Map<string, Set<string>>()
  const lazyCycleClosing: FileEdge[] = []
  for (const e of graph.edges) {
    if (e.kind !== 'lazy') continue
    let fromTarget = reach.get(e.to)
    if (fromTarget === undefined) {
      fromTarget = reachableFrom(e.to, staticAdjacency)
      reach.set(e.to, fromTarget)
    }
    if (fromTarget.has(e.from)) lazyCycleClosing.push({ from: e.from, to: e.to })
  }

  const libEntries = [...new Set(graph.allFiles.map(libEntryOf).filter((x): x is string => x !== null))].sort()

  return {
    layer: uniqueEdges(layer),
    appLeaf: uniqueEdges(appLeaf),
    staticCycles,
    lazyCycleDodges: [],
    lazyCycleClosing: uniqueEdges(lazyCycleClosing),
    libEntries,
  }
}

/** `baseline.json` text: one entry per line, sorted, so a fix shows as deleted lines. */
export function formatBaseline(b: Baseline): string {
  const block = (name: string, items: unknown[], last = false) => {
    const lines = items.map((item, i) => `    ${JSON.stringify(item)}${i < items.length - 1 ? ',' : ''}`)
    const body = items.length === 0 ? `  "${name}": []` : `  "${name}": [\n${lines.join('\n')}\n  ]`
    return body + (last ? '' : ',')
  }
  return [
    '{',
    '  "$comment": "Import debts measured against architecture/layers.json by __tests__/unit/architecture/layering.test.ts. Entries may only be removed.",',
    block('layer', b.layer.map((e) => ({ from: e.from, to: e.to, fromLayer: e.fromLayer, toLayer: e.toLayer }))),
    block('appLeaf', b.appLeaf.map((e) => ({ from: e.from, to: e.to }))),
    block('staticCycles', b.staticCycles),
    block('lazyCycleDodges', b.lazyCycleDodges.map((e) => ({ from: e.from, to: e.to })), true),
    '}',
    '',
  ].join('\n')
}
