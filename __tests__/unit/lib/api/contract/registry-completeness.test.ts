/**
 * The API registry and the route files agree, and the wrappers that check it
 * are on every verb.
 *
 * - Every `server/routes/v1/**​/route.ts`, and `server/routes/health/route.ts`, has a
 *   registry route whose path is `/api` and its directory under `server/routes`, with exactly the
 *   verbs it exports (inline, destructured from a route factory, or `export
 *   async function`); every registry route has its file.
 * - Every v1 verb export is built by a request wrapper that runs
 *   `checkDeclaredAction` — `createContextHandler`, `createContextParamsHandler`,
 *   `createContextFreeHandler` — directly or through one of the route
 *   factories listed below, which build every verb they return with one of
 *   them. (This replaces the old DELETE-only dispatch test: the wrapper, not a
 *   per-verb dispatch, is now what refuses an undeclared action.)
 * - `matchRoute` maps each route's canonical URL (every parameter filled with
 *   `x`) to that route, so the wrapper's check reads the right entry.
 * - No resource repeats another's path, and every verb either has a default or
 *   declares at least one action.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { listSourceFiles, REPO_ROOT } from '../../../../helpers/source-tree'
import { API, RESOURCES, matchRoute, type ApiPath } from '@/lib/api/contract'
import type { RouteSpec, VerbSpec } from '@/lib/api/contract/define'

const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const WRAPPERS = ['createContextHandler', 'createContextParamsHandler', 'createContextFreeHandler']

/** Route factories: each builds every verb it returns with a request wrapper (checked below). */
const FACTORIES: Record<string, string> = {
  createAtlasCollectionHandlers: 'lib/atlas/routes/atlas-route-factory.ts',
  createAtlasItemHandlers: 'lib/atlas/routes/atlas-route-factory.ts',
  createDisguiseCollectionHandlers: 'lib/disguises/routes/disguise-route-factory.ts',
  createDisguiseItemHandlers: 'lib/disguises/routes/disguise-route-factory.ts',
  createInventoryCollectionHandlers: 'lib/inventory/routes/inventory-route-factory.ts',
  createInventoryItemHandlers: 'lib/inventory/routes/inventory-route-factory.ts',
  createWardrobeCollectionHandlers: 'lib/wardrobe/routes/wardrobe-route-factory.ts',
  createWardrobeItemHandlers: 'lib/wardrobe/routes/wardrobe-route-factory.ts',
  createItemImagesRoute: 'lib/mount-index/item-images-route.ts',
  createOwnerMountLinkRoutes: 'lib/mount-index/owner-mount-links-routes.ts',
  createScenarioItemHandlers: 'lib/mount-index/scenario-item-route-factory.ts',
  createInstanceSettingHandlers: 'lib/api/instance-setting-handlers.ts',
  createProfileCollectionRoutes: 'lib/profiles/routes/profile-route-factory.ts',
  createProfileItemRoutes: 'lib/profiles/routes/profile-route-factory.ts',
}

/** `/api/health` is in the registry for the reference and answers unwrapped, during start-up. */
const UNWRAPPED = new Set(['/api/health'])

/** Directories under `server/routes` that are outside the registry (documented by hand). */
const OUTSIDE = ['server/routes/plugin-routes/', 'server/routes/themes/']

function parse(rel: string): ts.SourceFile {
  const abs = path.join(REPO_ROOT, rel)
  return ts.createSourceFile(abs, fs.readFileSync(abs, 'utf8'), ts.ScriptTarget.Latest, true)
}

function isExported(node: ts.Node): boolean {
  return (ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
}

function calleeName(expr: ts.Expression): string | null {
  let e = expr
  while (ts.isCallExpression(e) && ts.isCallExpression(e.expression)) e = e.expression
  if (!ts.isCallExpression(e)) return null
  return ts.isIdentifier(e.expression) ? e.expression.text : null
}

interface RouteFile {
  rel: string
  routePath: string
  /** verb → null when built by a wrapper or a listed factory, else why not */
  verbs: Map<string, string | null>
}

function readRouteFile(rel: string): RouteFile {
  const routePath = '/api/' + path.dirname(rel).replace(/^server\/routes\//, '')
  const sf = parse(rel)
  const verbs = new Map<string, string | null>()
  const topCalls = new Map<string, string | null>() // `const x = factory(...)` → factory name
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer && ts.isCallExpression(d.initializer)) {
        topCalls.set(d.name.text, calleeName(d.initializer))
      }
    }
  }
  const factoryVerdict = (name: string | null) =>
    name && FACTORIES[name] ? null : `built by ${name ?? 'an expression'}, not a wrapper or a listed factory`

  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && isExported(st) && VERBS.includes(st.name.text)) {
      verbs.set(st.name.text, 'a bare `export async function`, not wrapped')
    }
    if (!ts.isVariableStatement(st) || !isExported(st)) continue
    for (const d of st.declarationList.declarations) {
      if (ts.isObjectBindingPattern(d.name)) {
        const name = d.initializer ? calleeName(d.initializer) : null
        for (const el of d.name.elements) {
          const verb = (el.propertyName ?? el.name).getText(sf)
          if (VERBS.includes(verb)) verbs.set(verb, factoryVerdict(name))
        }
        continue
      }
      if (!ts.isIdentifier(d.name) || !VERBS.includes(d.name.text) || !d.initializer) continue
      const init = d.initializer
      const name = calleeName(init)
      if (name && WRAPPERS.includes(name)) {
        verbs.set(d.name.text, null)
      } else if (ts.isArrowFunction(init)) {
        // `(req) => handlers.GET(req, noParams)` over `const handlers = factory(…)`
        const m = init.body.getText(sf).match(/^(\w+)\.(GET|POST|PUT|PATCH|DELETE)\(/)
        verbs.set(d.name.text, m && topCalls.has(m[1]) ? factoryVerdict(topCalls.get(m[1]) ?? null) : 'an arrow that is not a factory handler')
      } else {
        verbs.set(d.name.text, factoryVerdict(name))
      }
    }
  }
  return { rel, routePath, verbs }
}

const routeFiles = listSourceFiles({ roots: ['server/routes'], extensions: ['.ts'] })
  .filter((rel) => rel.endsWith('/route.ts'))
  .filter((rel) => !OUTSIDE.some((prefix) => rel.startsWith(prefix)))
  .map(readRouteFile)

describe('API registry completeness', () => {
  it('finds the route files', () => {
    expect(routeFiles.length).toBeGreaterThan(150)
  })

  it('every route file has a registry route with exactly its verbs', () => {
    const problems: string[] = []
    for (const file of routeFiles) {
      const spec = (API as Record<string, RouteSpec>)[file.routePath]
      if (!spec) {
        problems.push(`${file.rel}: no registry route '${file.routePath}'`)
        continue
      }
      const exported = [...file.verbs.keys()].sort()
      const declared = Object.keys(spec).sort()
      if (exported.join() !== declared.join()) {
        problems.push(`${file.routePath}: route.ts exports [${exported}], registry declares [${declared}]`)
      }
    }
    expect(problems).toEqual([])
  })

  it('every registry route has its route file', () => {
    const paths = new Set(routeFiles.map((f) => f.routePath))
    expect(Object.keys(API).filter((p) => !paths.has(p))).toEqual([])
  })

  it('every v1 verb is built by a request wrapper or a listed route factory', () => {
    const problems: string[] = []
    for (const file of routeFiles) {
      if (UNWRAPPED.has(file.routePath)) continue
      for (const [verb, why] of file.verbs) if (why) problems.push(`${file.rel} ${verb}: ${why}`)
    }
    expect(problems).toEqual([])
  })

  it('every listed factory builds each verb it returns with a request wrapper', () => {
    const problems: string[] = []
    for (const [factory, rel] of Object.entries(FACTORIES)) {
      const sf = parse(rel)
      const fn = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === factory)
      if (!fn?.body) {
        problems.push(`${rel}: no function ${factory}`)
        continue
      }
      let found = 0
      const visit = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && VERBS.includes(n.name.text) && n.initializer) {
          found++
          const name = calleeName(n.initializer)
          if (!name || !WRAPPERS.includes(name)) problems.push(`${rel} ${factory} ${n.name.text}: built by ${name ?? 'an expression'}`)
        }
        ts.forEachChild(n, visit)
      }
      visit(fn.body)
      if (found === 0) problems.push(`${rel} ${factory}: defines no verb`)
    }
    expect(problems).toEqual([])
  })

  it('matchRoute maps every route’s canonical URL to that route', () => {
    const problems: string[] = []
    for (const routePath of Object.keys(API) as ApiPath[]) {
      const url = routePath.replace(/\[\[?(\.\.\.)?[^\]]+\]\]?/g, 'x')
      const matched = matchRoute(url)
      if (matched !== routePath) problems.push(`${url} → ${matched}, expected ${routePath}`)
    }
    expect(problems).toEqual([])
  })

  it('no resource repeats a path another declares', () => {
    const counts = new Map<string, number>()
    for (const resource of RESOURCES) {
      for (const routePath of Object.keys(resource.routes)) counts.set(routePath, (counts.get(routePath) ?? 0) + 1)
    }
    expect([...counts].filter(([, n]) => n > 1).map(([p]) => p)).toEqual([])
    expect(counts.size).toBe(Object.keys(API).length)
  })

  it('every verb has a default or at least one action', () => {
    const problems: string[] = []
    for (const [routePath, spec] of Object.entries(API as Record<string, RouteSpec>)) {
      for (const [verb, verbSpec] of Object.entries(spec) as Array<[string, VerbSpec]>) {
        const actions = verbSpec.actions ? Object.keys(verbSpec.actions) : null
        if (actions !== null && actions.length === 0) problems.push(`${routePath} ${verb}: empty actions (omit the key)`)
        if (!verbSpec.default && !actions?.length) problems.push(`${routePath} ${verb}: neither a default nor an action`)
      }
    }
    expect(problems).toEqual([])
  })
})
