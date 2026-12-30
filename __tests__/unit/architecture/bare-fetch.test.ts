/**
 * Every request the server makes to the outside has a time limit
 * (refactor-5-1-reads-at-scale.md §5.8, S13.P10).
 *
 * Fails on a bare `fetch(` call in `server/`, or in `lib/` outside the UI
 * layer, that has no `signal` property on an object-literal options argument
 * and is not on the explicit list of browser-side helpers.
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const GLOBAL_RECEIVERS = new Set(['globalThis', 'global', 'window', 'self'])

function isGlobalFetch(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) return expression.text === 'fetch'
  if (ts.isPropertyAccessExpression(expression)) {
    return (
      expression.name.text === 'fetch'
      && ts.isIdentifier(expression.expression)
      && GLOBAL_RECEIVERS.has(expression.expression.text)
    )
  }
  return false
}

function hasObjectLiteralSignal(arg: ts.Expression | undefined): boolean {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return false
  return arg.properties.some((prop) => {
    if (ts.isShorthandPropertyAssignment(prop)) {
      return prop.name.text === 'signal'
    }
    if (ts.isPropertyAssignment(prop)) {
      const { name } = prop
      if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
        return name.text === 'signal'
      }
    }
    return false
  })
}

function findBareFetchCalls(file: FenceFile): Hit[] {
  if (!file.text.includes('fetch')) return []
  const sourceFile = file.ast()
  const hits: Hit[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isGlobalFetch(node.expression) && !hasObjectLiteralSignal(node.arguments[1])) {
      hits.push(hitAt(file, node.getStart(sourceFile), node.getWidth(sourceFile)))
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(sourceFile, visit)
  return hits
}

defineFence({
  name: 'a server request with no time limit',
  door: '`safeFetch` (`lib/net/safe-fetch.ts`), or pass a `signal` in `fetch` options',
  roots: ['lib', 'server'],
  exclude: [
    'lib/ui/',
    'lib/editor/',
    'lib/keyboard/',
    'lib/library/',
    'lib/mentions/',
    'lib/spellcheck/',
    'lib/text-replacement/',
    'lib/clipboard-utils.ts',
    'lib/download-utils.ts',
    'lib/share-utils.ts',
  ],
  sees: [
    'server/routes/v1/plugins/route.ts',
    'lib/tools/handlers/web-search-handler.ts',
    'lib/llm/pricing-fetcher.ts',
  ],
  find: findBareFetchCalls,
  allowed: {
    'lib/fetch-helpers.ts': {
      matches: 1,
      reason: 'browser JSON fetch helper called by Angular UI services and components',
    },
    'lib/query/fetcher.ts': {
      matches: 1,
      reason: 'browser TanStack Query fetcher called by Angular query hooks',
    },
    'lib/char-insert/load.ts': {
      matches: 1,
      reason: 'browser dataset loader called by the chat composer character picker',
    },
    'lib/characters/delete-character.ts': {
      matches: 1,
      reason: 'browser character delete helper called by the Aurora shelf and character page',
    },
    'lib/wardrobe/item-images-client.ts': {
      matches: 5,
      reason: 'browser wardrobe image helpers called by Angular wardrobe components',
    },
  },
  catches: [
    'await fetch(url)',
    "await fetch(url, { method: 'POST' })",
    'await fetch(url, init)',
    'await globalThis.fetch(url)',
  ],
  passes: [
    'await fetch(url, { signal: AbortSignal.timeout(5000) })',
    'await fetch(url, { ...init, signal })',
    'await safeFetch(url, { maxBytes: 10 })',
    'await client.fetch(url)',
  ],
})
