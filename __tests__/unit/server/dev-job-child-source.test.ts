/**
 * `server/dev-job-child-source.ts` decides which saves restart the job child in
 * development. It skips the `ui` layer of the layer map, on the ground that
 * the child can never load a file there. Both halves of that are held here:
 *
 * - its layer resolver agrees with the layer ratchet's for every `lib/` file;
 * - nothing the child's entry reaches, through any import that survives
 *   compilation (static, lazy `import()`, `require`), is a file it skips;
 * - the ratchet's baseline records no import into the `ui` layer.
 */

import { buildImportGraph, reachableFrom } from '../../helpers/import-graph'
import { layerResolver, readBaseline, readLayerMap } from '../../helpers/layer-map'
import { listSourceFiles } from '../../helpers/source-tree'

import { jobChildMayLoad, libLayerOf } from '@/server/dev-job-child-source'

const CHILD_ENTRY = 'lib/background-jobs/child/child-entry.ts'

describe('server/dev-job-child-source.ts', () => {
  it("resolves every lib/ file to the layer the ratchet gives it", () => {
    const resolver = layerResolver(readLayerMap())
    const files = listSourceFiles({ roots: ['lib'] })
    expect(files.length).toBeGreaterThan(100)
    const disagree = files
      .filter((rel) => libLayerOf(rel) !== resolver.layerOf(rel))
      .map((rel) => `${rel}: ${libLayerOf(rel)} vs ${resolver.layerOf(rel)}`)
    expect(disagree).toEqual([])
  })

  it('skips nothing the job child can load', () => {
    const graph = buildImportGraph(['lib', 'server', 'migrations'], { emitted: true })
    const adjacency = new Map<string, string[]>()
    for (const edge of graph.edges) {
      if (edge.kind === 'type') continue
      const out = adjacency.get(edge.from) ?? []
      out.push(edge.to)
      adjacency.set(edge.from, out)
    }
    const reached = [...reachableFrom(CHILD_ENTRY, adjacency)]
    expect(reached.length).toBeGreaterThan(100)
    const skipped = reached.filter((rel) => /^(?:lib|migrations)\/.+\.tsx?$/.test(rel) && !jobChildMayLoad(rel))
    expect(skipped).toEqual([])
  }, 60_000)

  it('rests on a baseline with no import into the ui layer', () => {
    const baseline = readBaseline()
    expect(baseline.layer.filter((edge) => edge.toLayer === 'ui')).toEqual([])
  })

  it('restarts for server-side lib/ and migrations/ source, not for client code or other files', () => {
    expect(jobChildMayLoad('lib/background-jobs/host/job-dispatcher.ts')).toBe(true)
    expect(jobChildMayLoad('lib/plugins/loader.ts')).toBe(true)
    expect(jobChildMayLoad('migrations/scripts/reencrypt-api-keys.ts')).toBe(true)
    expect(jobChildMayLoad('lib/hooks/useSomething.ts')).toBe(false)
    expect(jobChildMayLoad('lib/toast.tsx')).toBe(false)
    expect(jobChildMayLoad('server/routes/v1/x/route.ts')).toBe(false)
    expect(jobChildMayLoad('lib/README.md')).toBe(false)
  })
})
