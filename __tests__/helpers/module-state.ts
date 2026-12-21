/**
 * Module-level mutable state and top-level side effects in server code, as
 * the process-wide state rule counts them
 * (docs/developer/features/complete/refactor-4-17-layering.md §5.4;
 * "Process-wide state" in docs/developer/rules/platform.md). Read by
 * `__tests__/unit/architecture/module-state.test.ts`.
 *
 * Server code is every `lib/` file outside the ui layer of
 * `architecture/layers.json` and without a `'use client'` directive, and
 * every file under `server/`. In it, an item is a top-level declarator that
 * holds state of its own:
 *
 *  - every `let` or `var`;
 *  - a `const` holding a `Map`, `Set`, `WeakMap`, `WeakSet`, `EventEmitter`,
 *    array or object literal that the file mutates (a mutating method call on
 *    it, or an assignment or `delete` through it);
 *  - a `const` holding an instance of a project class (declared in the file,
 *    or imported from `@/…` or a relative path).
 *
 * A `const` whose value comes from `processSingleton(…)` or a shared helper
 * (`createKeyedLock`, `createSingleFlight`, `createCache`) is a call, not an
 * item: its state already lives on `globalThis`.
 *
 * A top-level side effect is an item too (`effect`), because the development
 * server runs a module again when it or something it imports changes, and the
 * effect then happens again: a top-level statement other than a declaration,
 * an import or export, or `void <name>` (a call, an `if`, a loop, a `try`), and
 * a declarator whose value is a timer (`setInterval`, `setTimeout`,
 * `setImmediate`) or a listener or watcher (`….on(`, `….once(`,
 * `….addListener(`, `watch(`). A top-level `processSingleton(…)` call is
 * not one: it makes its value once per process. An effect is named by what it
 * calls (`process.on`, or `if` for a statement that is not a call), with
 * `#2`, `#3` … for repeats in one file.
 */

import ts from 'typescript'

import { layerResolver, readLayerMap } from './layer-map'
import { readSourceFiles, type SourceFile } from './source-tree'

export type ModuleStateKind = 'let' | 'collection' | 'array' | 'object' | 'instance' | 'effect'

export interface ModuleStateItem {
  file: string
  name: string
  line: number
  kind: ModuleStateKind
  /** The constructor, for `collection` and `instance`. */
  ctor?: string
}

const COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'EventEmitter', 'Array'])

/** Methods that change the receiver: collections, arrays and event emitters. */
const MUTATORS = new Set([
  'set', 'add', 'delete', 'clear',
  'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
  'on', 'once', 'off', 'addListener', 'prependListener', 'prependOnceListener',
  'removeListener', 'removeAllListeners', 'setMaxListeners',
])

const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*['"]use client['"]/

/** The `lib/` and `server/` files the rule covers. */
export function serverSourceFiles(): SourceFile[] {
  const layers = layerResolver(readLayerMap())
  const lib = readSourceFiles({ roots: ['lib'] }).filter(
    (f) => layers.layerOf(f.rel) !== 'ui' && !USE_CLIENT.test(f.text),
  )
  return [...lib, ...readSourceFiles({ roots: ['server'] })]
}

/**
 * Calls whose value, held at the top level, is a timer, a listener, a watcher
 * or a registration: a callee whose last name is a timer, or begins with `on`
 * (`on`, `once`, `onWritten`), `register`, `subscribe`, `listen` or `watch`,
 * or is `addListener` / `prependListener`. Held in a declaration or as the
 * default export.
 */
const EFFECT_CALL =
  /(?:^|\.)(?:setInterval|setTimeout|setImmediate|on|once|on[A-Z]\w*|register\w*|subscribe\w*|listen\w*|watch\w*|addListener|prependListener)$/

/** The callee of a call, as text without type arguments, or null. */
function calleeText(e: ts.Expression, sf: ts.SourceFile): string | null {
  const x = unwrap(e)
  if (!x) return null
  if (ts.isAwaitExpression(x) || ts.isVoidExpression(x)) return calleeText(x.expression, sf)
  if (ts.isCallExpression(x)) return unwrap(x.expression)!.getText(sf).replace(/\s+/g, '')
  return null
}

/** Top-level side effects (see the module comment). */
export function findTopLevelEffects(file: SourceFile): ModuleStateItem[] {
  const sf = ts.createSourceFile(file.rel, file.text, ts.ScriptTarget.Latest, true, file.rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const items: ModuleStateItem[] = []
  const seen = new Map<string, number>()
  const add = (name: string, node: ts.Node) => {
    const n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    items.push({
      file: file.rel,
      name: n === 1 ? name : `${name}#${n}`,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      kind: 'effect',
    })
  }
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st)) {
      const x = unwrap(st.expression)!
      if (ts.isStringLiteral(x)) continue // a directive
      if (ts.isVoidExpression(x) && ts.isIdentifier(unwrap(x.expression)!)) continue // a type assertion
      const callee = calleeText(x, sf)
      if (callee === 'processSingleton') continue
      add(callee ?? ts.SyntaxKind[x.kind], st)
    } else if (
      ts.isIfStatement(st) || ts.isTryStatement(st) || ts.isForStatement(st) || ts.isForOfStatement(st) ||
      ts.isForInStatement(st) || ts.isWhileStatement(st) || ts.isDoStatement(st) || ts.isSwitchStatement(st) || ts.isBlock(st)
    ) {
      add(ts.isIfStatement(st) ? 'if' : ts.isTryStatement(st) ? 'try' : ts.isBlock(st) ? 'block' : 'loop', st)
    } else if (ts.isVariableStatement(st) && !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
      for (const d of st.declarationList.declarations) {
        const callee = d.initializer ? calleeText(d.initializer, sf) : null
        if (callee && EFFECT_CALL.test(callee)) add(callee, d)
      }
    } else if (ts.isExportAssignment(st)) {
      const callee = calleeText(st.expression, sf)
      if (callee && EFFECT_CALL.test(callee)) add(callee, st)
    }
  }
  return items
}

function unwrap(e: ts.Expression | undefined): ts.Expression | undefined {
  let x = e
  while (
    x &&
    (ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isTypeAssertionExpression(x))
  ) {
    x = x.expression
  }
  return x
}

/** The leftmost identifier of `a.b[c].d`, or null. */
function baseIdentifier(e: ts.Expression): string | null {
  let x: ts.Expression = e
  for (;;) {
    const u = unwrap(x)!
    if (ts.isPropertyAccessExpression(u) || ts.isElementAccessExpression(u)) x = u.expression
    else return ts.isIdentifier(u) ? u.text : null
  }
}

/** Names the file mutates through a method call, an assignment, an update or `delete`. */
function mutatedNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression)!
      if (ts.isPropertyAccessExpression(callee) && MUTATORS.has(callee.name.text)) {
        const base = baseIdentifier(callee.expression)
        if (base) names.add(base)
      }
      if (ts.isPropertyAccessExpression(callee) && callee.getText(sf) === 'Object.assign' && node.arguments[0]) {
        const target = unwrap(node.arguments[0])!
        if (ts.isIdentifier(target)) names.add(target.text)
      }
    }
    const writeTarget =
      (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && node.left) ||
      ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken) &&
        node.operand) ||
      (ts.isDeleteExpression(node) && node.expression)
    if (writeTarget) {
      const t = unwrap(writeTarget as ts.Expression)!
      if (ts.isPropertyAccessExpression(t) || ts.isElementAccessExpression(t)) {
        const base = baseIdentifier(t)
        if (base) names.add(base)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return names
}

/** Classes declared in the file or imported from the project. */
function projectClassNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  for (const st of sf.statements) {
    if (ts.isClassDeclaration(st) && st.name) names.add(st.name.text)
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text
      if (!spec.startsWith('@/') && !spec.startsWith('.')) continue
      const clause = st.importClause
      if (!clause) continue
      if (clause.name) names.add(clause.name.text)
      const bindings = clause.namedBindings
      if (bindings && ts.isNamedImports(bindings)) for (const el of bindings.elements) names.add(el.name.text)
    }
  }
  return names
}

export function findModuleState(file: SourceFile): ModuleStateItem[] {
  const sf = ts.createSourceFile(file.rel, file.text, ts.ScriptTarget.Latest, true, file.rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  let mutated: Set<string> | null = null
  let classes: Set<string> | null = null
  const items: ModuleStateItem[] = []
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    if (st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue
    const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0
    for (const d of st.declarationList.declarations) {
      const line = sf.getLineAndCharacterOfPosition(d.getStart(sf)).line + 1
      if (!isConst) {
        const names = ts.isIdentifier(d.name) ? [d.name.text] : d.name.elements.map((e) => e.getText(sf))
        for (const name of names) items.push({ file: file.rel, name, line, kind: 'let' })
        continue
      }
      if (!ts.isIdentifier(d.name)) continue
      const name = d.name.text
      const init = unwrap(d.initializer)
      if (!init) continue
      if (ts.isNewExpression(init)) {
        const ctor = init.expression.getText(sf)
        if (COLLECTIONS.has(ctor)) {
          mutated ??= mutatedNames(sf)
          if (mutated.has(name)) items.push({ file: file.rel, name, line, kind: 'collection', ctor })
        } else {
          classes ??= projectClassNames(sf)
          if (ts.isIdentifier(init.expression) && classes.has(ctor)) items.push({ file: file.rel, name, line, kind: 'instance', ctor })
        }
      } else if (ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init)) {
        mutated ??= mutatedNames(sf)
        if (mutated.has(name)) items.push({ file: file.rel, name, line, kind: ts.isArrayLiteralExpression(init) ? 'array' : 'object' })
      }
    }
  }
  return items
}

/** Every item in server code: its state, then its top-level effects, by file. */
export function findAllModuleState(): ModuleStateItem[] {
  return serverSourceFiles().flatMap((f) => [...findModuleState(f), ...findTopLevelEffects(f)])
}
