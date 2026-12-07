/**
 * @jest-environment node
 *
 * Every provider call a bundled plugin makes has a time limit (#484).
 *
 * The chat path has carried a budget (`LLMParams.requestTimeoutMs`) for a long
 * time; image generation, embeddings, web search, key checks and model lists
 * did not. A provider that accepted the connection and then went quiet held
 * the call for the SDK's ten minutes per attempt, retries on top, or for ever
 * on a bare `fetch`. This fence reads every plugin source with the TypeScript
 * parser and fails on:
 *
 * - a `new OpenAI(…)` or `new Anthropic(…)` whose options carry no `timeout`
 *   (directly, or by spreading `buildSdkClientOptions(…)`);
 * - a `new GoogleGenAI(…)` whose `httpOptions` carry no `timeout`;
 * - a `fetch(…)` whose init object carries no `signal`.
 *
 * The options must be an object literal written at the call, so the bound is
 * visible where the call is made.
 *
 * OpenRouter's own SDK (`new OpenRouter(…)`) is bounded when the SDK leaves
 * the tree (refactor 4.17, spec 2 Phase 4). Its sites are held at today's
 * count below; the allowance can only shrink.
 */

import ts from 'typescript'
import { compareWithBaseline, readSourceFiles } from '../../helpers/source-tree'

const SDK_CLIENTS = new Set(['OpenAI', 'Anthropic'])
const SDK_OPTION_HELPERS = new Set(['buildSdkClientOptions'])

/** `new OpenRouter(…)` sites, unbounded until the SDK goes (Phase 4). */
const OPENROUTER_SDK_ALLOWANCE: Record<string, number> = {
  'plugins/dist/qtap-plugin-openrouter/embedding-provider.ts': 3,
  'plugins/dist/qtap-plugin-openrouter/image-provider.ts': 2,
  'plugins/dist/qtap-plugin-openrouter/pricing-fetcher.ts': 1,
  'plugins/dist/qtap-plugin-openrouter/provider.ts': 2,
}

interface Scan {
  violations: string[]
  checked: number
  openRouterSites: number
}

function propertyName(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
    const name = prop.name
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text
  }
  return undefined
}

function unwrap(expr: ts.Expression): ts.Expression {
  let e = expr
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression
  return e
}

/**
 * Whether an object literal names `key`, directly or through a spread of a
 * conditional whose object-literal branch names it (the Google chat stream,
 * which honors only a caller's budget).
 */
function hasKey(obj: ts.ObjectLiteralExpression, key: string): boolean {
  return obj.properties.some((prop) => {
    if (propertyName(prop) === key) return true
    if (!ts.isSpreadAssignment(prop)) return false
    const spread = unwrap(prop.expression)
    if (ts.isConditionalExpression(spread)) {
      return [spread.whenTrue, spread.whenFalse].some((branch) => {
        const b = unwrap(branch)
        return ts.isObjectLiteralExpression(b) && hasKey(b, key)
      })
    }
    return false
  })
}

function spreadsSdkHelper(obj: ts.ObjectLiteralExpression): boolean {
  return obj.properties.some((prop) => {
    if (!ts.isSpreadAssignment(prop)) return false
    const spread = unwrap(prop.expression)
    return ts.isCallExpression(spread) && ts.isIdentifier(spread.expression) && SDK_OPTION_HELPERS.has(spread.expression.text)
  })
}

function objectArg(args: ts.NodeArray<ts.Expression> | undefined, index: number): ts.ObjectLiteralExpression | undefined {
  const arg = args?.[index]
  if (!arg) return undefined
  const e = unwrap(arg)
  return ts.isObjectLiteralExpression(e) ? e : undefined
}

function isFetchCallee(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) return callee.text === 'fetch'
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'fetch' &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'globalThis'
  )
}

function scanSource(rel: string, text: string): Scan {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const scan: Scan = { violations: [], checked: 0, openRouterSites: 0 }
  const where = (node: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`

  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text
      if (name === 'OpenRouter') scan.openRouterSites++
      if (SDK_CLIENTS.has(name)) {
        scan.checked++
        const opts = objectArg(node.arguments, 0)
        if (!opts || !(hasKey(opts, 'timeout') || spreadsSdkHelper(opts))) {
          scan.violations.push(`${where(node)} new ${name}(…) has no timeout`)
        }
      }
      if (name === 'GoogleGenAI') {
        scan.checked++
        const opts = objectArg(node.arguments, 0)
        const httpOptions = opts?.properties.find(
          (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyName(p) === 'httpOptions',
        )
        const http = httpOptions ? unwrap(httpOptions.initializer) : undefined
        if (!http || !ts.isObjectLiteralExpression(http) || !hasKey(http, 'timeout')) {
          scan.violations.push(`${where(node)} new GoogleGenAI(…) has no httpOptions.timeout`)
        }
      }
    }
    if (ts.isCallExpression(node) && isFetchCallee(node.expression)) {
      scan.checked++
      const init = objectArg(node.arguments, 1)
      if (!init || !hasKey(init, 'signal')) {
        scan.violations.push(`${where(node)} fetch(…) has no signal`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return scan
}

describe('plugin provider calls carry a time limit (#484)', () => {
  const files = readSourceFiles({ roots: ['plugins/dist'], extensions: ['.ts'] })
  const scans = files.map((f) => ({ rel: f.rel, scan: scanSource(f.rel, f.text) }))

  it('scans the plugin sources', () => {
    expect(files.length).toBeGreaterThan(60)
    expect(files.map((f) => f.rel)).toContain('plugins/dist/qtap-plugin-openai/image-provider.ts')
    const checked = scans.reduce((n, s) => n + s.scan.checked, 0)
    expect(checked).toBeGreaterThan(60)
  })

  it('bounds every OpenAI, Anthropic and GoogleGenAI client and every fetch', () => {
    const violations = scans.flatMap((s) => s.scan.violations)
    expect(violations).toEqual([])
  })

  it('holds the unbounded OpenRouter SDK sites at their allowance', () => {
    const found: Record<string, number> = {}
    for (const { rel, scan } of scans) if (scan.openRouterSites > 0) found[rel] = scan.openRouterSites
    expect(compareWithBaseline(found, OPENROUTER_SDK_ALLOWANCE)).toEqual({ added: [], grown: [], shrunk: [], gone: [] })
  })

  describe('the fence catches what it should', () => {
    const flagged = (code: string) => scanSource('sample.ts', code).violations.length

    it('flags an SDK client without a timeout', () => {
      expect(flagged(`const c = new OpenAI({ apiKey, defaultHeaders: {} })`)).toBe(1)
      expect(flagged(`const c = new Anthropic(options)`)).toBe(1)
      expect(flagged(`const c = new OpenAI({ apiKey, ...buildSdkClientOptions({ requestTimeoutMs: 1 }) })`)).toBe(0)
      expect(flagged(`const c = new Anthropic({ apiKey, timeout: 5, maxRetries: 0 })`)).toBe(0)
    })

    it('flags a GoogleGenAI client without httpOptions.timeout', () => {
      expect(flagged(`new GoogleGenAI({ apiKey, httpOptions: { headers: {} } })`)).toBe(1)
      expect(flagged(`new GoogleGenAI({ apiKey, timeout: 5 })`)).toBe(1)
      expect(flagged(`new GoogleGenAI({ apiKey, httpOptions: { timeout: 5 } })`)).toBe(0)
      expect(flagged(`new GoogleGenAI({ apiKey, httpOptions: { ...(t ? { timeout: t } : {}) } })`)).toBe(0)
    })

    it('flags a fetch without a signal', () => {
      expect(flagged(`await fetch(url)`)).toBe(1)
      expect(flagged(`await fetch(url, { headers })`)).toBe(1)
      expect(flagged(`await globalThis.fetch(url, init)`)).toBe(1)
      expect(flagged(`await fetch(url, { headers, signal })`)).toBe(0)
      expect(flagged(`await fetch(url, { signal: buildRequestAbortSignal({}) })`)).toBe(0)
    })
  })
})
