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

export interface PathRule {
  glob: string
  layer: string
  /** Why the file is not in its directory's layer. Required of a rule for one file ({@link unearnedPathRules}). */
  reason?: string
}

export interface LayerMap {
  layers: string[]
  pathRules: PathRule[]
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
  staticCycles: string[][]
  lazyCycleDodges: FileEdge[]
}

/** The roots the map covers; everything else is unchecked in both directions. */
export const MAPPED_ROOTS = ['lib', 'server', 'web'] as const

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
  /** Imports of `web/` (the Angular app) from outside it. There is no baseline for these: none is allowed. */
  webLeaf: FileEdge[]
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
  const webLeaf: FileEdge[] = []
  for (const e of graph.edges) {
    const fromLayer = resolver.layerOf(e.from)
    const toLayer = resolver.layerOf(e.to)
    if (fromLayer !== null && toLayer !== null && resolver.rank(toLayer) > resolver.rank(fromLayer)) {
      layer.push({ from: e.from, to: e.to, fromLayer, toLayer })
    }
    if (e.to.startsWith('web/') && !e.from.startsWith('web/')) {
      webLeaf.push({ from: e.from, to: e.to })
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
    webLeaf: uniqueEdges(webLeaf),
    staticCycles,
    lazyCycleDodges: [],
    lazyCycleClosing: uniqueEdges(lazyCycleClosing),
    libEntries,
  }
}

/**
 * What is wrong with the path rules that name one file (a glob without `*`),
 * one sentence each. Such a rule lifts a file out of its directory's layer, so
 * it must be earned: it says why, the file is there, and the file imports
 * nothing above the layer the rule names, by any kind of import. The imports
 * are judged by the rule's own layer and never by the baseline, so a rule
 * cannot rest on a debt.
 */
export function unearnedPathRules(map: LayerMap, graph: ImportGraph): string[] {
  const resolver = layerResolver(map)
  const files = new Set(graph.allFiles)
  const problems: string[] = []
  for (const rule of map.pathRules) {
    if (rule.glob.includes('*')) continue
    if ((rule.reason ?? '').trim().split(/\s+/).filter(Boolean).length < 3) {
      problems.push(`the path rule for ${rule.glob} needs a "reason": say why the file is ${rule.layer} and not in its directory's layer`)
    }
    if (!files.has(rule.glob)) {
      problems.push(`the path rule for ${rule.glob} names no file: correct the path or delete the rule`)
    }
    const above = graph.edges.filter((e) => {
      const toLayer = e.from === rule.glob ? resolver.layerOf(e.to) : null
      return toLayer !== null && resolver.rank(toLayer) > resolver.rank(rule.layer)
    })
    for (const e of uniqueEdges(above)) {
      problems.push(
        `${rule.glob} is ${rule.layer} by path rule but imports ${e.to} (${resolver.layerOf(e.to)}): remove the import, or the rule`,
      )
    }
  }
  return problems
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
    block('staticCycles', b.staticCycles),
    block('lazyCycleDodges', b.lazyCycleDodges.map((e) => ({ from: e.from, to: e.to })), true),
    '}',
    '',
  ].join('\n')
}
