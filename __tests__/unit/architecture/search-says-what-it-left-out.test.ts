/**
 * A search of every store says which ones it did not search (refactor 5.1,
 * S1.P19). `resolveSearchableStores` answers the stores whose rows are damaged
 * and whether every character vault was left out; a caller that takes only
 * `stores` turns "could not be read" into "no matches". The same holds for the
 * two searches that hand those facts on to a route.
 *
 * `searchDocumentChunks` is not here: its type asks for the stores, so a search
 * of everything by meaning has to resolve them itself.
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'
import { nodesWhere } from '../../helpers/repository-calls'

/** Each function that says what was left out, and the name its answer gives the damaged stores. */
const ANSWERS: ReadonlyMap<string, string> = new Map([
  ['resolveSearchableStores', 'unread'],
  ['searchDocumentText', 'unreadStores'],
  ['searchDocumentFiles', 'unreadStores'],
])

const calledName = (node: ts.Node): string =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : ''

/** What the answer of a call is bound to, when it is bound whole or taken apart at once. */
function boundTo(call: ts.Node): ts.BindingName | undefined {
  let node = call.parent
  while (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isConditionalExpression(node)) node = node.parent
  return ts.isVariableDeclaration(node) ? node.name : undefined
}

/** Whether a name is used again after the place that binds it. */
const isUsed = (file: FenceFile, name: ts.Node): boolean =>
  new RegExp(`(?<![\\w$])${name.getText()}\\b`).test(file.code.slice(name.parent.parent.getEnd()))

function handsOn(file: FenceFile, bound: ts.BindingName, unread: string): boolean {
  if (ts.isIdentifier(bound)) {
    const after = file.code.slice(bound.parent.getEnd())
    return new RegExp(`storesNotSearched\\(${bound.text}\\)`).test(after)
  }
  if (!ts.isObjectBindingPattern(bound)) return false
  const elements = bound.elements
  const rest = elements.find((element) => element.dotDotDotToken)
  if (rest) return isUsed(file, rest.name)
  return [unread, 'vaultsUnread'].every((field) => {
    const element = elements.find((each) => (each.propertyName ?? each.name).getText() === field)
    return element !== undefined && isUsed(file, element.name)
  })
}

function silentSearches(file: FenceFile): Hit[] {
  return nodesWhere(file.ast(), (node) => {
    const unread = ANSWERS.get(calledName(node))
    if (unread === undefined) return false
    const bound = boundTo(node)
    return bound === undefined || !handsOn(file, bound, unread)
  }).map((node) => hitAt(file, node.getStart(), node.getWidth()))
}

defineFence({
  name: 'a search of every store that does not say which it left out',
  door: '`storesNotSearched(searchable)` (lib/mount-index/searchable-stores.ts), beside the results',
  roots: ['lib', 'server'],
  sees: [
    'lib/mount-index/document-text-search.ts',
    'lib/mount-index/document-file-search.ts',
    'lib/search-replace/global/store-documents.ts',
    'lib/tools/handlers/search-scriptorium-handler.ts',
    'server/routes/v1/mount-points/route.ts',
    'server/routes/v1/ui/search/route.ts',
  ],
  find: silentSearches,
  catches: [
    'const ids = (await resolveSearchableStores()).stores.map((mp) => mp.id)',
    'const { stores } = await resolveSearchableStores(); use(stores)',
    'const { stores, vaultsUnread } = await resolveSearchableStores(); use(stores, vaultsUnread)',
    'const { stores, vaultsUnread, unread } = await resolveSearchableStores(); use(stores)',
    'const found = await resolveSearchableStores(); use(found.stores)',
    'const { results } = await searchDocumentFiles(q); answer(results)',
    'const { results, ...left } = await searchDocumentText(q); answer(results)',
  ],
  passes: [
    'const found = await resolveSearchableStores(); answer({ ...storesNotSearched(found) })',
    'const all = scope ? null : await resolveSearchableStores(); const left = all ? storesNotSearched(all) : {}',
    'const { stores, vaultsUnread, unread: lost } = await resolveSearchableStores(); use(stores, vaultsUnread, lost)',
    'const { results, ...left } = await searchDocumentFiles(q); answer({ results, ...left })',
  ],
})
