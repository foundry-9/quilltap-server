/**
 * The gate on lists that are read only to be counted ("Repositories" in
 * docs/developer/rules/data-and-jobs.md). A list finder reads, decodes and
 * validates whole rows, so its `.length` is the dearest way to a number, and a
 * row that was left out for damage is missing from it. SQL counts.
 *
 * It sees `(await repos.x.findY(…)).length`, and a variable that holds such a
 * list and is used for nothing but its length. A list that travels through a
 * helper or a field is not seen.
 *
 * `architecture/count-by-length.json` holds the reads from before the gate, by
 * file. A number there only goes down.
 */

import ts from 'typescript'

import COUNTED from '../../../architecture/count-by-length.json'
import { defineFence, enclosingFunction, hitAt } from '../../helpers/fence'
import { nodesWhere, repositoryMethodCalled } from '../../helpers/repository-calls'

const LIST_READ = /^_?(?:find|list|search|read|load|get)/

/** An expression without its brackets, its `await` and its casts. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node)
    ? bare(node.expression)
    : node
}

/** A finder called on the container, or by a repository on itself. */
function isListRead(expression: ts.Expression): boolean {
  const node = bare(expression)
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  // Awaited, or `this` is some other class with a list of its own.
  const own = node.expression.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isAwaitExpression(node.parent) ? node.expression.name.text : null
  return LIST_READ.test(repositoryMethodCalled(node) ?? own ?? '')
}

const isLengthOf = (node: ts.Node): boolean => ts.isPropertyAccessExpression(node) && node.name.text === 'length'

/** The nearest block, clause or file around a declaration: where its name is known. */
function scopeOf(node: ts.Node): ts.Node {
  return ts.isBlock(node) || ts.isSourceFile(node) || ts.isCaseOrDefaultClause(node) ? node : scopeOf(node.parent)
}

/** Whether a variable takes a list and is asked for its length and nothing else. */
function isOnlyCounted(node: ts.Node): boolean {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer || !isListRead(node.initializer)) return false
  const { name } = node
  const uses = nodesWhere(scopeOf(node), (other) =>
    ts.isIdentifier(other) && other.text === name.text && other !== name
    && !(ts.isPropertyAccessExpression(other.parent) && other.parent.name === other)
    && !(ts.isPropertyAssignment(other.parent) && other.parent.name === other))
  return uses.length > 0 && uses.every((use) => isLengthOf(use.parent))
}

defineFence({
  name: 'a list read only to be counted',
  door: 'a count in SQL: a `count…` method of the repository, one grouped count for many (`countByChatIds` and its kin), or `exists` where the question is whether there is any',
  roots: ['lib', 'server'],
  sees: ['lib/database/repositories/base.repository.ts', 'lib/services/home-data.service.ts', 'server/routes/v1/groups/route.ts'],
  find: (file) => (/\.length\b/.test(file.code)
    ? nodesWhere(file.ast(), (node) => (isLengthOf(node) && isListRead((node as ts.PropertyAccessExpression).expression)) || isOnlyCounted(node))
      .map((node) => ({ ...hitAt(file, node.getStart(), node.getWidth()), within: enclosingFunction(file, node.getStart()) }))
    : []),
  baseline: COUNTED.reads,
  catches: [
    'async function f() { return (await repos.chats.findByCharacterId(id)).length }',
    'async function f() { if ((await getRepositories().memories.findByChatId(id))!.length > 0) go() }',
    'async function f() { const rows = await this.repos.wardrobe.findByCharacterId(id); return { count: rows.length } }',
    'class R { async countAll() { return (await this.findAll()).length } }',
  ],
  passes: [
    'async function f() { return repos.chats.countRows({ characterId: id }) }',
    'async function f() { const rows = await repos.chats.findByCharacterId(id); log(rows.length); return rows }',
    'async function f() { const rows = await repos.chats.findByCharacterId(id); if (rows.length === 0) return; go({ rows }) }',
    'async function f() { return (await loadPieces(id)).length }',
    'class Registry { size() { return this.getAll().length } }',
  ],
})
