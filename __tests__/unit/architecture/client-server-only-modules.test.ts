/**
 * Browser code never reaches the server-only provider modules.
 *
 * The provider catalogue (`lib/plugins/provider-catalogue.ts`), the provider
 * door and its target check (`provider-door.ts`, `provider-target.ts`, which
 * also read the key store) and the plugin registries read plugin code, the
 * logger and, through them, the database and Node built-ins. A `'use client'` file that imports one of them, directly or
 * through any chain of value imports, makes the bundler pull all of that into
 * the browser bundle and the build fails; `tsc` and jest cannot see it. Browser
 * code reads provider facts from `GET /api/v1/providers` instead
 * (`useProvidersQuery` with a `select`; docs/developer/rules/platform.md), and
 * lists or probes a provider through `lib/hooks/use-provider-models.ts`.
 *
 * Walked: every `'use client'` file under `app/`, `components/`, `hooks/` and
 * `lib/`, along static and lazy (`import()`) edges — a bundler follows both —
 * and never along `import type` or all-type named imports, which are erased.
 * Not covered: other server-only modules (the database, the file store) and
 * Node built-ins reached from client code; those the build itself still
 * catches. The graph is `__tests__/helpers/import-graph.ts`, the layer gate's.
 */

import { buildImportGraph, type ImportGraph } from '../../helpers/import-graph'
import { MAPPED_ROOTS } from '../../helpers/layer-map'
import { readSourceFiles } from '../../helpers/source-tree'

/** Modules a browser bundle must never contain. */
const SERVER_ONLY = [
  'lib/plugins/provider-catalogue.ts',
  'lib/plugins/provider-door.ts',
  'lib/plugins/provider-registry.ts',
  'lib/plugins/provider-target.ts',
  'lib/plugins/search-provider-registry.ts',
  'lib/profiles/routes/descriptors.ts',
  'lib/profiles/routes/profile-route-factory.ts',
]

const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*['"]use client['"]/

let graph: ImportGraph
let clientFiles: string[]

beforeAll(() => {
  graph = buildImportGraph(MAPPED_ROOTS)
  clientFiles = readSourceFiles({ roots: MAPPED_ROOTS })
    .filter((file) => USE_CLIENT.test(file.text))
    .map((file) => file.rel)
    .sort()
})

/** The shortest value-import chain from `start` to any of `targets`, or null. */
function chainTo(start: string, targets: ReadonlySet<string>, adjacency: ReadonlyMap<string, string[]>): string[] | null {
  const parent = new Map<string, string | null>([[start, null]])
  const queue = [start]
  while (queue.length > 0) {
    const node = queue.shift()!
    if (targets.has(node)) {
      const chain: string[] = []
      for (let at: string | null = node; at !== null; at = parent.get(at) ?? null) chain.unshift(at)
      return chain
    }
    for (const next of adjacency.get(node) ?? []) {
      if (!parent.has(next)) {
        parent.set(next, node)
        queue.push(next)
      }
    }
  }
  return null
}

describe('client code and the server-only provider modules', () => {
  it('finds the client files to walk', () => {
    expect(clientFiles.length).toBeGreaterThan(100)
    expect(clientFiles).toContain('components/image-profiles/ImageProfileForm.tsx')
  })

  it('reaches none of them from any \'use client\' file', () => {
    const adjacency = new Map<string, string[]>()
    for (const edge of graph.edges) {
      if (edge.kind === 'type') continue
      const out = adjacency.get(edge.from) ?? []
      out.push(edge.to)
      adjacency.set(edge.from, out)
    }
    const targets = new Set(SERVER_ONLY)
    for (const target of SERVER_ONLY) expect(graph.allFiles).toContain(target)

    const problems = clientFiles
      .map((file) => chainTo(file, targets, adjacency))
      .filter((chain): chain is string[] => chain !== null)
      .map((chain) => `${chain[0]} reaches ${chain[chain.length - 1]}:\n    ${chain.join('\n    → ')}`)
    expect(problems).toEqual([])
  })
})
