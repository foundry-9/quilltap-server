/**
 * What the background-job child can load: every file that
 * `lib/background-jobs/child/child-entry.ts` reaches, by static and by lazy
 * imports, read as the compiler emits them (an import used only for types loads
 * nothing). For a gate on code that runs in the child, whatever folder it is in.
 *
 * It is what the child *can* load. A module on it may still run only in the
 * server process.
 */

import { buildImportGraph, reachableFrom } from './import-graph'

export const CHILD_ENTRY = 'lib/background-jobs/child/child-entry.ts'

/** The roots of `repository-locator.test.ts`, so that the two share one cache of the emitted imports. */
const ROOTS = ['lib', 'server', 'migrations', 'scripts'] as const

let modules: ReadonlySet<string> | undefined

/** Repo-relative paths, the entry included. Built once per test file. */
export function childModules(): ReadonlySet<string> {
  if (modules === undefined) {
    const graph = buildImportGraph(ROOTS, { emitted: true })
    const loads = new Map<string, string[]>()
    for (const edge of graph.edges) {
      if (edge.kind === 'type') continue
      const targets = loads.get(edge.from)
      if (targets) targets.push(edge.to)
      else loads.set(edge.from, [edge.to])
    }
    modules = reachableFrom(CHILD_ENTRY, loads)
  }
  return modules
}
