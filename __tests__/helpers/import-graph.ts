/**
 * The project import graph, for architecture tests.
 *
 * Every source file under the given roots is parsed with the TypeScript
 * compiler API (syntax only, no type checker) and each reference to another
 * project file becomes one edge per site. Five forms are read:
 *
 *  - `import … from 'x'` and `import 'x'`              → static (or type)
 *  - `export … from 'x'`                               → static (or type)
 *  - `import type …`, `export type … from`, an import
 *    whose every named binding is `type`, and the
 *    type expression `typeof import('x')`              → type
 *  - `import('x')` anywhere, and `require('x')` inside
 *    a function body                                    → lazy
 *  - `require('x')` and `import x = require('x')`
 *    evaluated while the module loads                   → static
 *
 * Specifiers are resolved against the repo root (`@/…`) or the importing file
 * (`./…`, `../…`); package imports and files outside the listed set are dropped.
 * Files are listed through the shared walker (`source-tree.ts`), never walked here.
 */

import path from 'node:path'
import ts from 'typescript'

import { listSourceFiles, readSourceFiles } from './source-tree'

export type ImportKind = 'static' | 'type' | 'lazy'

export interface ImportEdge {
  from: string
  to: string
  kind: ImportKind
  /** 1-based line of the specifier, for messages only. */
  line: number
}

export interface ImportGraph {
  /** Parsed source files (`.ts`, `.tsx`), repo-relative and sorted. */
  files: string[]
  /** Every file an import could resolve to (source, `.js`, `.json`, …), tests excluded. */
  allFiles: string[]
  /** One entry per import site. */
  edges: ImportEdge[]
}

/** Extensions a specifier may omit, in the order a bundler tries them. */
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json']

function resolveSpecifier(spec: string, fromRel: string, known: ReadonlySet<string>): string | null {
  let base: string
  if (spec.startsWith('@/')) base = spec.slice(2)
  else if (spec.startsWith('./') || spec.startsWith('../')) base = path.posix.join(path.posix.dirname(fromRel), spec)
  else return null
  base = path.posix.normalize(base)
  if (known.has(base)) return base
  for (const ext of RESOLVE_EXTENSIONS) if (known.has(base + ext)) return base + ext
  for (const ext of RESOLVE_EXTENSIONS) if (known.has(`${base}/index${ext}`)) return `${base}/index${ext}`
  return null
}

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  if (clause.name) return false
  const bindings = clause.namedBindings
  return (
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((el) => el.isTypeOnly)
  )
}

function isTypeOnlyExport(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true
  const clause = node.exportClause
  return (
    clause !== undefined &&
    ts.isNamedExports(clause) &&
    clause.elements.length > 0 &&
    clause.elements.every((el) => el.isTypeOnly)
  )
}

function isInsideFunction(node: ts.Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p) || ts.isClassStaticBlockDeclaration(p)) return true
  }
  return false
}

function literalArgument(call: ts.CallExpression): string | null {
  const arg = call.arguments[0]
  return arg && ts.isStringLiteralLike(arg) ? arg.text : null
}

/** The import sites of one file, unresolved. */
export function parseImports(rel: string, text: string): { spec: string; kind: ImportKind; line: number }[] {
  const kindOfScript = rel.endsWith('.tsx') || rel.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kindOfScript)
  const found: { spec: string; kind: ImportKind; line: number }[] = []
  const add = (specNode: ts.Node, spec: string, kind: ImportKind) => {
    found.push({ spec, kind, line: source.getLineAndCharacterOfPosition(specNode.getStart(source)).line + 1 })
  }

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      add(node.moduleSpecifier, node.moduleSpecifier.text, isTypeOnlyImport(node) ? 'type' : 'static')
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier, node.moduleSpecifier.text, isTypeOnlyExport(node) ? 'type' : 'static')
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      const kind: ImportKind = node.isTypeOnly ? 'type' : isInsideFunction(node) ? 'lazy' : 'static'
      add(node.moduleReference.expression, node.moduleReference.expression.text, kind)
    } else if (ts.isImportTypeNode(node)) {
      const arg = node.argument
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteralLike(arg.literal)) add(arg.literal, arg.literal.text, 'type')
    } else if (ts.isCallExpression(node)) {
      const spec = literalArgument(node)
      if (spec !== null) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          add(node.arguments[0], spec, 'lazy')
        } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          add(node.arguments[0], spec, isInsideFunction(node) ? 'lazy' : 'static')
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

export interface ImportGraphOptions {
  /**
   * Parse each file as the compiler emits it (`ts.transpileModule`), so an
   * import whose bindings are used only as types is gone, as it is at run
   * time. For questions about which modules load; slower (every file is
   * transpiled), and line numbers are the emitted file's.
   */
  emitted?: boolean
}

/** A file's text with its type-only imports elided, as the compiler emits it. */
function emittedText(rel: string, text: string): string {
  return ts.transpileModule(text, {
    fileName: rel,
    reportDiagnostics: false,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
      jsx: ts.JsxEmit.Preserve,
    },
  }).outputText
}

/**
 * Parses every `.ts` / `.tsx` file under `roots` (tests excluded) and returns
 * the edges between files of that set.
 */
export function buildImportGraph(roots: readonly string[], options: ImportGraphOptions = {}): ImportGraph {
  const sources = readSourceFiles({ roots })
  const allFiles = listSourceFiles({ roots, extensions: RESOLVE_EXTENSIONS })
  const known = new Set(allFiles)
  const edges: ImportEdge[] = []
  for (const file of sources) {
    // A declaration file emits nothing, so it imports nothing at run time.
    const text = !options.emitted ? file.text : file.rel.endsWith('.d.ts') ? '' : emittedText(file.rel, file.text)
    for (const site of parseImports(file.rel, text)) {
      const to = resolveSpecifier(site.spec, file.rel, known)
      if (to !== null && to !== file.rel) edges.push({ from: file.rel, to, kind: site.kind, line: site.line })
    }
  }
  return { files: sources.map((f) => f.rel), allFiles, edges }
}

/**
 * Strongly-connected components of more than one file, each sorted, the list
 * sorted by first member. Iterative Tarjan, so deep chains cannot overflow the stack.
 */
export function stronglyConnectedComponents(nodes: readonly string[], adjacency: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const result: string[][] = []
  let counter = 0

  for (const root of nodes) {
    if (index.has(root)) continue
    const work: { node: string; next: number }[] = [{ node: root, next: 0 }]
    index.set(root, counter)
    low.set(root, counter)
    counter++
    stack.push(root)
    onStack.add(root)
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const out = adjacency.get(frame.node) ?? []
      if (frame.next < out.length) {
        const w = out[frame.next++]
        if (!index.has(w)) {
          index.set(w, counter)
          low.set(w, counter)
          counter++
          stack.push(w)
          onStack.add(w)
          work.push({ node: w, next: 0 })
        } else if (onStack.has(w)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(w)!))
        }
        continue
      }
      work.pop()
      if (work.length > 0) {
        const parent = work[work.length - 1].node
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!))
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = []
        let w: string
        do {
          w = stack.pop()!
          onStack.delete(w)
          component.push(w)
        } while (w !== frame.node)
        if (component.length > 1) result.push(component.sort())
      }
    }
  }
  return result.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

/** Every node reachable from `start` (inclusive) along `adjacency`. */
export function reachableFrom(start: string, adjacency: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set<string>([start])
  const queue = [start]
  while (queue.length > 0) {
    const node = queue.pop()!
    for (const next of adjacency.get(node) ?? []) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}
