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
 * OpenRouter's SDK left the tree in refactor 4.17 (spec 2 Phase 4); its calls
 * are bounded `fetch`es now, held here like every other, and
 * `openrouter-sdk-removed-guard.test.ts` keeps the package out.
 *
 * A plugin moved onto the contract-1 SDK (spec 2 Phase 6 on,
 * `MOVED_BUNDLED_PLUGINS`) takes its budgets from the SDK's call-budget
 * table: a `fetch` signal made at the call is a `callSignal(…)` call, an SDK
 * client spreads `sdkCallOptions(…)`, and the interim five-minute helpers are
 * not used. A chat turn keeps its own budget (`LLMParams.requestTimeoutMs`,
 * spec 2 §5.5), so `buildRequestAbortSignal` and `buildSdkClientOptions`
 * given the turn's params are allowed (an Anthropic chat client spreads the
 * latter); given an object literal, or nothing, each is the interim bound. A signal handed
 * in from elsewhere (a helper's parameter, a first-byte timer's) is judged
 * where it is made.
 *
 * A moved plugin also makes no deadline of its own with `AbortSignal.timeout`
 * (a signal made into a variable first escapes the `fetch` check above),
 * except where the table has no kind for the call: `OWN_DEADLINES` names each
 * such file, how many it holds and why, and a count that no longer matches
 * fails. Moderation had no kind until SDK 1.2.0; the OpenAI and NanoGPT
 * moderation plugins now take `callSignal('moderation')` (S1.P17).
 */

import ts from 'typescript'
import { MOVED_BUNDLED_PLUGINS } from '../../helpers/moved-bundled-plugins'
import { readSourceFiles } from '../../helpers/source-tree'

const SDK_CLIENTS = new Set(['OpenAI', 'Anthropic'])
const SDK_OPTION_HELPERS = new Set(['buildSdkClientOptions', 'sdkCallOptions'])

interface Scan {
  violations: string[]
  checked: number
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
  const scan: Scan = { violations: [], checked: 0 }
  const where = (node: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`

  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text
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

/** The interim helpers a moved plugin no longer names: its non-chat budgets come from the table. */
const INTERIM_BUDGET_NAMES = new Set(['DEFAULT_REQUEST_TIMEOUT_MS'])

/** Helpers that are the chat turn's budget when given the turn's params, and the interim bound otherwise. */
const TURN_BUDGET_HELPERS = ['buildRequestAbortSignal', 'buildSdkClientOptions'] as const

function isCallTo(expr: ts.Expression, name: string): boolean {
  const e = unwrap(expr)
  return ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === name
}

/**
 * `buildRequestAbortSignal` or `buildSdkClientOptions` given the chat turn's
 * params: the turn's own budget. Given an object literal, or nothing, it is
 * the interim bound.
 */
function isChatBudget(expr: ts.Expression): boolean {
  const e = unwrap(expr)
  if (!TURN_BUDGET_HELPERS.some((name) => isCallTo(e, name))) return false
  const first = (e as ts.CallExpression).arguments[0]
  return first !== undefined && !ts.isObjectLiteralExpression(unwrap(first))
}

/**
 * Whether a `fetch` signal is bounded by the table or the chat turn where it
 * is made: every call in it (both sides of `??` / `||`, both branches of
 * `?:`) is `callSignal(…)` or the chat budget. A plain name or property is a
 * signal made elsewhere.
 */
function isTableOrChatSignal(expr: ts.Expression): boolean {
  const e = unwrap(expr)
  if (ts.isCallExpression(e)) return isCallTo(e, 'callSignal') || isChatBudget(e)
  if (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || e.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return isTableOrChatSignal(e.left) && isTableOrChatSignal(e.right)
  }
  if (ts.isConditionalExpression(e)) return isTableOrChatSignal(e.whenTrue) && isTableOrChatSignal(e.whenFalse)
  return true
}

/** Where a moved plugin's source bounds a call some other way than the call-budget table. */
function scanMovedSource(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: string[] = []
  const where = (node: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && INTERIM_BUDGET_NAMES.has(node.text)) {
      found.push(`${where(node)} uses ${node.text}; use the call-budget table (callSignal, sdkCallOptions)`)
    }
    for (const name of TURN_BUDGET_HELPERS) {
      if (ts.isCallExpression(node) && isCallTo(node, name) && !isChatBudget(node)) {
        found.push(`${where(node)} uses ${name} without the turn's params; use the call-budget table (callSignal, sdkCallOptions)`)
      }
    }
    if (ts.isCallExpression(node) && isFetchCallee(node.expression)) {
      const init = objectArg(node.arguments, 1)
      const signal = init?.properties.find((p) => propertyName(p) === 'signal')
      if (!signal || (ts.isPropertyAssignment(signal) && !isTableOrChatSignal(signal.initializer))) {
        found.push(`${where(node)} fetch(…) signal is not callSignal(…)`)
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && SDK_CLIENTS.has(node.expression.text)) {
      const opts = objectArg(node.arguments, 0)
      const spreadsTable = opts?.properties.some(
        (p) => ts.isSpreadAssignment(p) && (isCallTo(p.expression, 'sdkCallOptions') || isChatBudget(p.expression)),
      )
      if (!spreadsTable) {
        found.push(`${where(node)} new ${node.expression.text}(…) does not spread sdkCallOptions(…) or the turn's buildSdkClientOptions(params)`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

/**
 * A moved plugin's own `AbortSignal.timeout(…)` deadlines, allowed only where
 * the call-budget table has no kind for the call.
 */
const OWN_DEADLINES: Record<string, { count: number; reason: string }> = {
  'plugins/dist/qtap-plugin-llamacpp/model-management.ts': {
    count: 1,
    reason: 'llama.cpp\'s router model-management commands (load, unload, delete): the table has no kind for them',
  },
}

/** Where a source makes a deadline of its own with `AbortSignal.timeout(…)`. */
function ownDeadlines(rel: string, text: string): string[] {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'timeout' &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'AbortSignal'
    ) {
      found.push(`${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

describe('plugin provider calls carry a time limit (#484)', () => {
  const files = readSourceFiles({ roots: ['plugins/dist'], extensions: ['.ts'] })
  const scans = files.map((f) => ({ rel: f.rel, scan: scanSource(f.rel, f.text) }))

  it('scans the plugin sources', () => {
    expect(files.length).toBeGreaterThan(60)
    expect(files.map((f) => f.rel)).toContain('plugins/dist/qtap-plugin-openai/image-provider.ts')
    const checked = scans.reduce((n, s) => n + s.scan.checked, 0)
    expect(checked).toBeGreaterThanOrEqual(36)
  })

  it('bounds every OpenAI, Anthropic and GoogleGenAI client and every fetch', () => {
    const violations = scans.flatMap((s) => s.scan.violations)
    expect(violations).toEqual([])
  })

  it('takes every moved plugin’s budgets from the call-budget table', () => {
    const moved = files.filter((f) => MOVED_BUNDLED_PLUGINS.includes(f.rel.split('/')[2]))
    expect(new Set(moved.map((f) => f.rel.split('/')[2]))).toEqual(new Set(MOVED_BUNDLED_PLUGINS))
    expect(moved.flatMap((f) => scanMovedSource(f.rel, f.text))).toEqual([])
  })

  it('a moved plugin makes no deadline of its own, except where the table has no kind', () => {
    const moved = files.filter((f) => MOVED_BUNDLED_PLUGINS.includes(f.rel.split('/')[2]))
    const counts: Record<string, number> = {}
    for (const f of moved) {
      const hits = ownDeadlines(f.rel, f.text)
      if (hits.length > 0) counts[f.rel] = hits.length
    }
    expect(counts).toEqual(Object.fromEntries(Object.entries(OWN_DEADLINES).map(([rel, { count }]) => [rel, count])))
  })

  describe('the fence catches what it should', () => {
    it('finds an own deadline, even one made before the call', () => {
      expect(ownDeadlines('sample.ts', `const deadline = AbortSignal.timeout(15_000)\nawait fetch(url, { signal: deadline })`)).toEqual(['sample.ts:1'])
      expect(ownDeadlines('sample.ts', `await fetch(url, { signal: callSignal('moderation') })`)).toEqual([])
    })

    it('flags a moved plugin’s call bounded outside the table', () => {
      const flaggedMoved = (code: string) => scanMovedSource('sample.ts', code).length
      expect(flaggedMoved(`await fetch(url, { signal: buildRequestAbortSignal({}) })`)).toBe(2)
      expect(flaggedMoved(`await fetch(url, { headers })`)).toBe(1)
      expect(flaggedMoved(`await fetch(url, { signal: AbortSignal.timeout(5) })`)).toBe(1)
      expect(flaggedMoved(`await fetch(url, { signal: signal ?? AbortSignal.timeout(5) })`)).toBe(1)
      expect(flaggedMoved(`await fetch(url, { signal: callSignal('search') })`)).toBe(0)
      expect(flaggedMoved(`await fetch(url, { signal: signal ?? callSignal('modelList') })`)).toBe(0)
      expect(flaggedMoved(`await fetch(url, { signal: buildRequestAbortSignal(params, ms) })`)).toBe(0)
      expect(flaggedMoved(`await fetch(url, { signal })`)).toBe(0)
      expect(flaggedMoved(`const s = buildRequestAbortSignal()`)).toBe(1)
      expect(flaggedMoved(`new OpenAI({ apiKey, timeout: 5 })`)).toBe(1)
      expect(flaggedMoved(`new OpenAI({ apiKey, ...sdkCallOptions('keyCheck') })`)).toBe(0)
      expect(flaggedMoved(`const t = DEFAULT_REQUEST_TIMEOUT_MS`)).toBe(1)
      expect(flaggedMoved(`new Anthropic({ apiKey, ...buildSdkClientOptions(params) })`)).toBe(0)
      expect(flaggedMoved(`new Anthropic({ apiKey, ...buildSdkClientOptions({ requestTimeoutMs: 5 }) })`)).toBe(2)
      expect(flaggedMoved(`new Anthropic({ apiKey, ...sdkCallOptions('modelList') })`)).toBe(0)
      expect(flaggedMoved(`const o = buildSdkClientOptions()`)).toBe(1)
    })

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
