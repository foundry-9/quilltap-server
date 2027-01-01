/**
 * Which calls read one row and fail when it is damaged, whether the read stands
 * at the call or in a helper that the call reaches. For `one-damaged-row.test.ts`.
 *
 * It works on the syntax of the source, without types. A call by name is
 * followed to its function, in the file or through an import. A call of a
 * method, or of a function handed over as an argument, is not.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { mayAnswerNull, nodesWhere, repositoryMethodCalled } from './repository-calls'
import { REPO_ROOT } from './source-tree'

/** `readForTier` (lib/mount-index/unread-tier.ts) names the tier in `unread` and answers undefined. */
const DOORS = new Set(['readEach', 'readOr', 'readForTier'])

/** Reads that answer what is stored without asking a schema: they fail when the database does, never for one row. */
const NOT_VALIDATED = new Set([
  'docMountFileLinks.findByIdWithContent', 'docMountFileLinks.findByMountPointAndPath', 'docMountFileLinks.findFiling',
  'docMountBlobs.findByLinkId', 'docMountBlobs.findByMountPointAndPath',
  'docMountLinkAliases.findLinkIdByLegacyFileId', 'chats.findChatIdForMessage',
])

const nameCalled = (node: ts.CallExpression): string =>
  ts.isIdentifier(node.expression) ? node.expression.text
    : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''

/** `repos.groups.findByIdRaw(id)`, `docMountPoints.findById(id)`, `repos.docMountDocuments.findByFileId(id)`. */
function readsOneRow(node: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false
  const method = node.expression.name.text
  if (!method.startsWith('find')) return false
  const receiver = node.expression.expression.getText().replace(/\s+/g, '').split('.').pop()!
  if (NOT_VALIDATED.has(`${receiver}.${method}`)) return false
  return (/^findById(?!s)/.test(method) && repositoryMethodCalled(node) !== null)
    || mayAnswerNull(`${receiver[0]?.toUpperCase()}${receiver.slice(1)}Repository`, method)
}

/** Whether `parent` keeps a failure in `child` from going further. A catch that throws again does not, unless only what is not a failed read. */
export function stopsAFailure(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isTryStatement(parent) && parent.catchClause && parent.tryBlock === child) {
    return parent.catchClause.block.getText().includes('isUnreadableError')
      || nodesWhere(parent.catchClause.block, ts.isThrowStatement).length === 0
  }
  if (ts.isPropertyAccessExpression(parent) && parent.expression === child) return parent.name.text === 'catch'
  return ts.isCallExpression(parent) && parent.arguments.includes(child as ts.Expression) && DOORS.has(nameCalled(parent))
}

interface Module {
  /** Every named function, at any depth. */
  functions: Map<string, ts.Node>
  imports: Map<string, { rel: string; name: string }>
  reexports: string[]
}

const modules = new Map<string, Module | null>()

function resolveModule(from: string, specifier: string): string | null {
  const base = specifier.startsWith('@/') ? specifier.slice(2)
    : specifier.startsWith('.') ? path.posix.join(path.posix.dirname(from), specifier) : null
  return base && ([`${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((rel) => fs.existsSync(path.join(REPO_ROOT, rel))) ?? null)
}

function describeModule(rel: string, source: ts.SourceFile): Module {
  const found: Module = { functions: new Map(), imports: new Map(), reexports: [] }
  for (const statement of source.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) continue
    const target = resolveModule(rel, (statement.moduleSpecifier as ts.StringLiteral).text)
    if (!target) continue
    const named = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause
    if (named && (ts.isNamedImports(named) || ts.isNamedExports(named))) {
      for (const { name, propertyName } of named.elements) found.imports.set(name.text, { rel: target, name: (propertyName ?? name).text })
    } else if (ts.isExportDeclaration(statement)) found.reexports.push(target)
  }
  nodesWhere(source, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) found.functions.set(node.name.text, node.body)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isFunctionLike(node.initializer)) {
      found.functions.set(node.name.text, node.initializer)
    }
    return false
  })
  return found
}

function moduleAt(rel: string): Module | null {
  let found = modules.get(rel)
  if (found === undefined) {
    // The repositories are the reads themselves.
    found = /^lib\/(database|repositories)\//.test(rel) ? null
      : describeModule(rel, ts.createSourceFile(rel, fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'), ts.ScriptTarget.Latest, true))
    modules.set(rel, found)
  }
  return found
}

const failing = new Map<ts.Node, boolean>()

function functionFails(at: { rel: string; module: Module } | null, name: string): boolean {
  if (!at) return false
  const body = at.module.functions.get(name)
  if (!body) {
    const elsewhere = at.module.imports.get(name)
    const targets = elsewhere ? [elsewhere] : at.module.reexports.map((rel) => ({ rel, name }))
    return targets.some((target) => {
      const module = moduleAt(target.rel)
      return module !== null && functionFails({ rel: target.rel, module }, target.name)
    })
  }
  const known = failing.get(body)
  if (known !== undefined) return known
  failing.set(body, false) // a function that calls itself
  const reachesTheCaller = (node: ts.Node): boolean => {
    for (let child = node; child !== body; child = child.parent) if (stopsAFailure(child.parent, child)) return false
    return true
  }
  const fails = nodesWhere(body, (node) => ts.isCallExpression(node) && failsOnOneRow(node, at) && reachesTheCaller(node)).length > 0
  failing.set(body, fails)
  return fails
}

function failsOnOneRow(node: ts.CallExpression, at: { rel: string; module: Module }): boolean {
  return readsOneRow(node) || (ts.isIdentifier(node.expression) && !DOORS.has(node.expression.text) && functionFails(at, node.expression.text))
}

/** The calls of a file that fail when the one row they read is damaged. */
export function oneRowReads(rel: string, source: ts.SourceFile): ts.Node[] {
  const at = { rel, module: describeModule(rel, source) }
  return nodesWhere(source, (node) => ts.isCallExpression(node) && failsOnOneRow(node, at))
}
