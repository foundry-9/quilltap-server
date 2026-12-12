/**
 * @jest-environment node
 *
 * The repository locator's two rules ("Repositories" in
 * docs/developer/rules/data-and-jobs.md; refactor-4-17-layering.md §5.3).
 *
 * `lib/repositories/locator.ts` hands out the container; the factory
 * (`lib/repositories/factory.ts`) registers the builder when it loads. So:
 *
 *  1. Only the modules the repositories themselves import (the document-store,
 *     vault and overlay modules, and the repositories that reach the
 *     container) import the locator. Everything else imports the factory.
 *  2. Every entry point whose static closure reaches a locator importer has
 *     the factory in that closure too, or the locator would throw
 *     `RepositoriesNotComposedError` in that bundle. A module loaded only by a
 *     lazy import counts as covered when every unit that can load it is.
 *
 * Jest maps the locator to a shim over the factory, so no other test sees a
 * break in either rule. The graph is read as the compiler emits each file: an
 * import used only for types loads nothing.
 */

import path from 'node:path'

import { buildImportGraph, type ImportGraph, reachableFrom } from '../../helpers/import-graph'
import { readSourceFiles } from '../../helpers/source-tree'

const LOCATOR = 'lib/repositories/locator.ts'
const FACTORY = 'lib/repositories/factory.ts'

const ROOTS = [
  'lib',
  'app',
  'components',
  'hooks',
  'instrumentation.ts',
  'server.ts',
  'proxy.ts',
  'migrations',
  'scripts',
] as const

/**
 * The files that may import the locator. (`__mocks__/repositories-locator.ts`,
 * the Jest shim, imports the factory and is outside the walked roots.)
 */
const LOCATOR_IMPORTERS = new Set([
  FACTORY,
  'lib/characters/vault/hydrate.ts',
  'lib/characters/vault/items.ts',
  'lib/characters/vault/scaffold.ts',
  'lib/characters/vault/write.ts',
  'lib/database/document-store-overlay.ts',
  'lib/database/repositories/chats.repository.ts',
  'lib/database/repositories/doc-mount-blobs.repository.ts',
  'lib/database/repositories/doc-mount-folders.repository.ts',
  'lib/groups/group-store/overlay.ts',
  'lib/mount-index/character-vault.ts',
  'lib/mount-index/database-store.ts',
  'lib/mount-index/ensure-official-store.ts',
  'lib/mount-index/ensure-owner-store.ts',
  'lib/mount-index/folder-paths.ts',
  'lib/mount-index/item-folder-ops.ts',
  'lib/mount-index/mount-chunk-cache.ts',
  'lib/mount-index/store-write-guard.ts',
  'lib/mount-index/vault-projection.ts',
  'lib/projects/project-store/overlay.ts',
  'lib/wardrobe/vault-readers.ts',
  'lib/wardrobe/vault-sync.ts',
  'lib/wardrobe/vault-writes.ts',
])

/**
 * Lazily loaded units counted as having the factory, though no static closure
 * that loads them shows it.
 */
const COVERED_WITHOUT_FACTORY: Record<string, string> = {
  'lib/startup/move-shared-wardrobe-to-general.ts':
    "Loaded only by the start-up phase table (lib/startup/phases/server.ts, in the lib/startup/run-phases.ts unit instrumentation.ts loads), after the run-migrations phase's '@/migrations' import has loaded the factory in the same module registry.",
  'lib/file-storage/watcher.ts':
    "Loaded only by the start-up phase table (lib/startup/phases/server.ts, in the lib/startup/run-phases.ts unit instrumentation.ts loads), after the run-migrations phase's '@/migrations' import has loaded the factory in the same module registry.",
  'lib/file-storage/reconciliation.ts':
    "Loaded only by the start-up phase table (lib/startup/phases/server.ts, in the lib/startup/run-phases.ts unit instrumentation.ts loads), after the run-migrations phase's '@/migrations' import has loaded the factory in the same module registry.",
  'lib/background-jobs/child/child-repositories-proxy.ts':
    'Required by the locator only in the job child, which gets the proxy and needs no builder.',
}

/** Fixed entry points; app entries, `'use server'` files, scripts and migrations are found below. */
const FIXED_ENTRIES = [
  'instrumentation.ts',
  'server.ts',
  'proxy.ts',
  'lib/background-jobs/child/child-entry.ts',
  'lib/terminal/ws.ts',
  'lib/realtime/ws.ts',
]

const APP_ENTRY = /^app\/(?:.*\/)?(?:page|layout|route|template|default|loading|error|not-found|global-error)\.tsx?$/
const USE_SERVER = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*['"]use server['"]/

let graph: ImportGraph
let staticAdjacency: Map<string, string[]>
let lazyAdjacency: Map<string, string[]>
let entries: string[]

const closures = new Map<string, Set<string>>()
function closure(file: string): Set<string> {
  let found = closures.get(file)
  if (found === undefined) {
    found = reachableFrom(file, staticAdjacency)
    closures.set(file, found)
  }
  return found
}

beforeAll(() => {
  graph = buildImportGraph(ROOTS, { emitted: true })
  staticAdjacency = new Map()
  lazyAdjacency = new Map()
  for (const e of graph.edges) {
    if (e.kind === 'type') continue
    const adjacency = e.kind === 'static' ? staticAdjacency : lazyAdjacency
    const out = adjacency.get(e.from) ?? []
    if (!out.includes(e.to)) out.push(e.to)
    adjacency.set(e.from, out)
  }
  const useServer = readSourceFiles({ roots: ['app', 'lib', 'components'] })
    .filter((f) => USE_SERVER.test(f.text))
    .map((f) => f.rel)
  entries = [
    ...new Set([
      ...FIXED_ENTRIES.filter((f) => graph.files.includes(f)),
      ...graph.files.filter(
        (f) => APP_ENTRY.test(f) || f.startsWith('scripts/') || f.startsWith('migrations/'),
      ),
      ...useServer,
    ]),
  ].sort()
})

function locatorImporters(): string[] {
  return [...new Set(graph.edges.filter((e) => e.to === LOCATOR && e.kind !== 'type').map((e) => e.from))].sort()
}

/**
 * The units that reach a locator importer with no factory guaranteed: entries
 * whose closure lacks it, and lazily loaded units of which some loader is
 * not covered (least fixpoint, so a ring of lazy loads proves nothing).
 */
function uncovered(covered: ReadonlySet<string>): string[] {
  const importers = new Set(locatorImporters())
  const entrySet = new Set(entries)
  const units = new Set(entries)
  const loaders = new Map<string, Set<string>>()
  const work = [...entries]
  while (work.length > 0) {
    const unit = work.pop()!
    for (const file of closure(unit)) {
      for (const target of lazyAdjacency.get(file) ?? []) {
        // A unit that lazily loads itself (index → doc-mount-points → index)
        // is already loaded; it is not one of its own loaders.
        if (target === unit) continue
        const set = loaders.get(target) ?? new Set<string>()
        set.add(unit)
        loaders.set(target, set)
        if (!units.has(target)) {
          units.add(target)
          work.push(target)
        }
      }
    }
  }

  const hasFactory = new Map<string, boolean>()
  for (const unit of units) hasFactory.set(unit, closure(unit).has(FACTORY) || covered.has(unit))
  let changed = true
  while (changed) {
    changed = false
    for (const unit of units) {
      if (hasFactory.get(unit) || entrySet.has(unit)) continue
      const from = loaders.get(unit)
      if (from && from.size > 0 && [...from].every((l) => hasFactory.get(l))) {
        hasFactory.set(unit, true)
        changed = true
      }
    }
  }

  return [...units]
    .filter((unit) => !hasFactory.get(unit))
    .map((unit) => ({ unit, reached: [...closure(unit)].filter((f) => importers.has(f)) }))
    .filter(({ reached }) => reached.length > 0)
    .map(
      ({ unit, reached }) =>
        `${unit}${entrySet.has(unit) ? '' : ' (lazily loaded)'} reaches ${reached.slice(0, 3).join(', ')}${reached.length > 3 ? ', …' : ''} but not ${FACTORY}: import the factory there`,
    )
    .sort()
}

describe('the repository locator', () => {
  it('finds the entry points', () => {
    expect(entries).toEqual(expect.arrayContaining([...FIXED_ENTRIES, 'app/layout.tsx']))
    expect(entries.some((f) => f.startsWith('app/api/') && f.endsWith('/route.ts'))).toBe(true)
    expect(entries.length).toBeGreaterThan(300)
  })

  it('is imported only by the modules the repositories import', () => {
    const outside = locatorImporters()
      .filter((f) => !LOCATOR_IMPORTERS.has(f))
      .map(
        (f) =>
          `${f} imports ${LOCATOR}; import @/lib/repositories/factory instead (only the store, vault and overlay modules the repositories import use the locator)`,
      )
    expect(outside).toEqual([])
  })

  it('has no allowlisted importer that no longer imports it', () => {
    const present = new Set(locatorImporters())
    const stale = [...LOCATOR_IMPORTERS]
      .filter((f) => !present.has(f))
      .map((f) => `${f} no longer imports the locator: delete it from LOCATOR_IMPORTERS`)
    expect(stale).toEqual([])
  })

  it('is reached only where the factory has been loaded', () => {
    expect(uncovered(new Set(Object.keys(COVERED_WITHOUT_FACTORY)))).toEqual([])
  })

  it('has no entry in COVERED_WITHOUT_FACTORY that is not needed', () => {
    const all = Object.keys(COVERED_WITHOUT_FACTORY)
    const stale = all
      .filter((f) => uncovered(new Set(all.filter((x) => x !== f))).length === 0)
      .map((f) => `${f} is covered without the allowlist: delete it from COVERED_WITHOUT_FACTORY`)
    expect(stale).toEqual([])
  })

  it('reads imports as emitted: a type-only use loads nothing', () => {
    // dry-scope.ts imports RepositoryContainer from the factory for its type only.
    const from = path.posix.join('lib', 'repositories', 'dry-scope.ts')
    expect(graph.edges.some((e) => e.from === from && e.to === FACTORY && e.kind !== 'type')).toBe(false)
  })
})
