/**
 * A route's declared `query` names exactly the query parameters it reads.
 *
 * The registry (`lib/api/contract/`) declares each operation's query
 * parameters as a Zod object (`OperationSpec.query`). The generated reference
 * and the api-schema endpoint publish them, so a parameter the route reads and
 * the registry does not name is one no client can learn of, and a declared one
 * the route ignores is a promise it does not keep. For every registry route:
 *
 * - R is every name its own files read: `searchParams.get|getAll|has('…')`
 *   (directly or through a local alias of a `URLSearchParams`), `limit` and
 *   `offset` where it calls `readPagination`, `includeArchived` where it calls
 *   `readIncludeArchived`, and `download` where it calls `wantsAttachment` or
 *   `dispositionFor`. Its files are the `route.ts`, its siblings, and every
 *   subdirectory holding no route of its own (`handlers/`, `actions/`, …).
 * - E is what code under `lib/` reads on its behalf (a route factory, a system
 *   tool), listed in LIB_READERS with the file; each listed name must still be
 *   read in that file, so the list cannot go stale.
 * - D is the union of the keys of every `query` its operations declare.
 *
 * D must equal R ∪ E. A route that hands the whole query to a schema
 * (`Object.fromEntries(searchParams)`, `getQueryParamsWithoutAction`) cannot
 * show its names here, so it must declare a `query` (that schema) and D must
 * hold R ∪ E. `action` is the dispatcher's and is never declared.
 * Design: docs/developer/features/complete/refactor-4-17-api-contract.md §5.4, §7.
 */

import fs from 'node:fs'
import path from 'node:path'
import type { ZodType } from 'zod'
import { listSourceFiles, REPO_ROOT, stripComments } from '../../../../helpers/source-tree'
import { API, type ApiPath } from '@/lib/api/contract'
import type { OperationSpec, RouteSpec, VerbSpec } from '@/lib/api/contract/define'

/** Names read under `lib/` for a route, by the file that reads them. */
const LIB_READERS: Partial<Record<ApiPath, Array<{ file: string; names: string[] }>>> = {
  '/api/v1/atlas': [{ file: 'lib/atlas/routes/atlas-route-factory.ts', names: ['includeArchived', 'folder'] }, { file: 'lib/atlas/routes/lore-draft.ts', names: ['scope', 'id'] }],
  '/api/v1/atlas/[entryId]/images': [{ file: 'lib/mount-index/item-images-route.ts', names: ['scope', 'id'] }],
  '/api/v1/characters/[id]/atlas': [{ file: 'lib/atlas/routes/atlas-route-factory.ts', names: ['includeArchived', 'folder'] }],
  '/api/v1/characters/[id]/disguises': [{ file: 'lib/disguises/routes/disguise-route-factory.ts', names: ['includeArchived', 'projectId', 'chatId'] }],
  '/api/v1/characters/[id]/inventory': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['includeArchived', 'shared', 'projectId', 'chatId'] }],
  '/api/v1/characters/[id]/inventory/[itemId]': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['projectId', 'chatId', 'force'] }],
  '/api/v1/characters/[id]/wardrobe': [{ file: 'lib/wardrobe/routes/wardrobe-route-factory.ts', names: ['includeArchived', 'shared', 'projectId', 'chatId'] }],
  '/api/v1/chats/[id]/messages/[messageId]': [{ file: 'lib/api/line-memory-choice.ts', names: ['memoryAction', 'skipConfirmation', 'warnedOf'] }],
  '/api/v1/disguises': [{ file: 'lib/disguises/routes/disguise-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/disguises/[disguiseId]/images': [{ file: 'lib/mount-index/item-images-route.ts', names: ['scope', 'id'] }],
  '/api/v1/embedding-profiles': [{ file: 'lib/profiles/routes/descriptors.ts', names: ['provider', 'apiKeyId', 'baseUrl'] }],
  '/api/v1/groups/[id]/atlas': [{ file: 'lib/atlas/routes/atlas-route-factory.ts', names: ['includeArchived', 'folder'] }],
  '/api/v1/groups/[id]/disguises': [{ file: 'lib/disguises/routes/disguise-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/groups/[id]/inventory': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['includeArchived', 'projectId', 'chatId'] }],
  '/api/v1/groups/[id]/inventory/[itemId]': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['projectId', 'chatId', 'force'] }],
  '/api/v1/groups/[id]/mount-points': [{ file: 'lib/mount-index/owner-mount-links-routes.ts', names: ['mountPointId'] }],
  '/api/v1/groups/[id]/scenarios': [{ file: 'lib/mount-index/scenario-item-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/groups/[id]/scenarios/[scenarioPath]': [{ file: 'lib/mount-index/scenario-item-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/groups/[id]/wardrobe': [{ file: 'lib/wardrobe/routes/wardrobe-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/image-profiles': [{ file: 'lib/profiles/routes/descriptors.ts', names: ['sortByCharacter', 'provider', 'apiKeyId', 'model', 'id'] }],
  '/api/v1/inventory': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['includeArchived', 'projectId', 'chatId'] }],
  '/api/v1/inventory/[itemId]': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['projectId', 'chatId', 'force'] }],
  '/api/v1/inventory/[itemId]/images': [{ file: 'lib/mount-index/item-images-route.ts', names: ['scope', 'id'] }],
  '/api/v1/messages/[id]': [{ file: 'lib/api/line-memory-choice.ts', names: ['memoryAction', 'skipConfirmation', 'warnedOf'] }],
  '/api/v1/projects/[id]': [{ file: 'lib/image-gen/aesthetic.ts', names: ['kind'] }],
  '/api/v1/projects/[id]/atlas': [{ file: 'lib/atlas/routes/atlas-route-factory.ts', names: ['includeArchived', 'folder'] }],
  '/api/v1/projects/[id]/disguises': [{ file: 'lib/disguises/routes/disguise-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/projects/[id]/inventory': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['includeArchived', 'projectId', 'chatId'] }],
  '/api/v1/projects/[id]/inventory/[itemId]': [{ file: 'lib/inventory/routes/inventory-route-factory.ts', names: ['projectId', 'chatId', 'force'] }],
  '/api/v1/projects/[id]/mount-points': [{ file: 'lib/mount-index/owner-mount-links-routes.ts', names: ['mountPointId'] }],
  '/api/v1/projects/[id]/scenarios': [{ file: 'lib/mount-index/scenario-item-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/projects/[id]/scenarios/[scenarioPath]': [{ file: 'lib/mount-index/scenario-item-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/projects/[id]/wardrobe': [{ file: 'lib/wardrobe/routes/wardrobe-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/scenarios/[scenarioPath]': [{ file: 'lib/mount-index/scenario-item-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/system/image-aesthetics': [{ file: 'lib/image-gen/aesthetic.ts', names: ['kind'] }],
  '/api/v1/system/tools': [{ file: 'lib/system-tools/export.ts', names: ['type', 'scope', 'selectedIds', 'includeMemories'] }, { file: 'lib/system-tools/almanack-reports.ts', names: ['id', 'reportId', 'download'] }],
  '/api/v1/wardrobe': [{ file: 'lib/wardrobe/routes/wardrobe-route-factory.ts', names: ['includeArchived'] }],
  '/api/v1/wardrobe/[itemId]/images': [{ file: 'lib/mount-index/item-images-route.ts', names: ['scope', 'id'] }],
}

/** Helpers that read named parameters for whoever calls them. */
const HELPER_READS: Array<{ call: RegExp; names: string[] }> = [
  { call: /\breadPagination\s*\(/, names: ['limit', 'offset'] },
  { call: /\breadIncludeArchived\s*\(/, names: ['includeArchived'] },
  { call: /\b(?:wantsAttachment|dispositionFor)\s*\(/, names: ['download'] },
]

/** Reads that hand every parameter to a schema at once. */
const WHOLE_QUERY = [/Object\.fromEntries\(\s*[\w.()]*searchParams/, /\bgetQueryParamsWithoutAction\s*\(/]

const ALL_FILES = listSourceFiles({ roots: ['server/routes', 'lib'] })
const ROUTE_DIRS = new Set(ALL_FILES.filter((rel) => rel.endsWith('/route.ts')).map((rel) => path.dirname(rel)))

/** The files that belong to a route: its directory, and every subdirectory under it with no route of its own. */
function filesOfRoute(routePath: string): string[] {
  const dir = 'server/routes' + routePath.replace(/^\/api/, '')
  const owned = (rel: string): boolean => {
    if (!rel.startsWith(dir + '/')) return false
    let sub = path.dirname(rel)
    while (sub !== dir) {
      if (ROUTE_DIRS.has(sub)) return false
      sub = path.dirname(sub)
    }
    return true
  }
  // A subdirectory whose own subtree holds a route belongs to that route, not this one.
  return ALL_FILES.filter(owned).filter((rel) => {
    let sub = path.dirname(rel)
    while (sub !== dir) {
      for (const routeDir of ROUTE_DIRS) if (routeDir.startsWith(sub + '/')) return false
      sub = path.dirname(sub)
    }
    return true
  })
}

interface Reads {
  names: Set<string>
  whole: boolean
}

function readsOf(rel: string): Reads {
  const text = stripComments(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'))
  const names = new Set<string>()
  const receivers = ['searchParams']
  for (const m of text.matchAll(/(?:const|let)\s+(\w+)\s*(?::\s*URLSearchParams\s*)?=\s*[\w.()\s]*\.searchParams\s*(?:;|\n)/g)) {
    receivers.push(m[1])
  }
  for (const receiver of receivers) {
    const re = new RegExp(`\\b${receiver}\\s*\\.\\s*(?:get|getAll|has)\\(\\s*['"]([^'"]+)['"]\\s*\\)`, 'g')
    for (const m of text.matchAll(re)) names.add(m[1])
  }
  for (const helper of HELPER_READS) if (helper.call.test(text)) helper.names.forEach((n) => names.add(n))
  names.delete('action')
  return { names, whole: WHOLE_QUERY.some((re) => re.test(text)) }
}

/** The keys of an object schema, through a pipe or a default. */
function keysOf(schema: ZodType): string[] {
  const s = schema as unknown as { shape?: Record<string, unknown>; _zod: { def: { type: string; in?: ZodType; innerType?: ZodType } } }
  if (s.shape) return Object.keys(s.shape)
  const def = s._zod.def
  if (def.type === 'pipe' && def.in) return keysOf(def.in)
  if (def.innerType) return keysOf(def.innerType)
  throw new Error(`query schema is not an object schema (${def.type})`)
}

function operationsOf(routePath: ApiPath): Array<{ label: string; op: OperationSpec }> {
  const out: Array<{ label: string; op: OperationSpec }> = []
  for (const [verb, spec] of Object.entries(API[routePath] as RouteSpec) as Array<[string, VerbSpec]>) {
    if (spec.default) out.push({ label: verb, op: spec.default })
    for (const [action, op] of Object.entries(spec.actions ?? {})) out.push({ label: `${verb} ?action=${action}`, op })
  }
  return out
}

const sorted = (s: Iterable<string>) => [...new Set(s)].sort()

const ROUTES = (Object.keys(API) as ApiPath[]).sort()

describe('declared query parameters match what each route reads', () => {
  it.each(ROUTES)('%s', (routePath) => {
    const read = new Set<string>()
    let whole = false
    for (const rel of filesOfRoute(routePath)) {
      const r = readsOf(rel)
      r.names.forEach((n) => read.add(n))
      whole ||= r.whole
    }
    for (const { file, names } of LIB_READERS[routePath] ?? []) {
      const inFile = readsOf(file).names
      for (const name of names) {
        if (!inFile.has(name)) throw new Error(`LIB_READERS: ${file} no longer reads '${name}' for ${routePath}`)
        read.add(name)
      }
    }

    const declared = new Set<string>()
    let declaresAny = false
    for (const { label, op } of operationsOf(routePath)) {
      if (!op.query) continue
      declaresAny = true
      const keys = keysOf(op.query)
      expect({ label, hasAction: keys.includes('action') }).toEqual({ label, hasAction: false })
      keys.forEach((k) => declared.add(k))
    }

    if (whole) {
      expect({ routePath, declaresQuery: declaresAny }).toEqual({ routePath, declaresQuery: true })
      expect(sorted([...read].filter((n) => !declared.has(n)))).toEqual([])
    } else {
      expect({ routePath, declared: sorted(declared) }).toEqual({ routePath, declared: sorted(read) })
    }
  })

  it('every LIB_READERS entry names a registry route and an existing file', () => {
    for (const [routePath, readers] of Object.entries(LIB_READERS)) {
      expect(ROUTES).toContain(routePath)
      for (const { file } of readers ?? []) expect(fs.existsSync(path.join(REPO_ROOT, file))).toBe(true)
    }
  })
})
