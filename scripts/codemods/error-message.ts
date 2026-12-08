/**
 * Codemod: the error-to-message door (refactor-4-17-shared-utilities.md §5.3).
 *
 * Rewrites the three inline spellings onto `@/lib/error-utils`:
 *
 *   e instanceof Error ? e.message : String(e)    →  getErrorMessage(e)
 *   e instanceof Error ? e.message : 'Failed'     →  getErrorMessage(e, 'Failed')
 *   e instanceof Error ? e : undefined            →  toError(e)
 *
 * `e` may be an identifier, `this`, or a property chain of them
 * (`result.error`, `this.lastError`). A literal fallback of 'Unknown error'
 * is dropped, since it is the door's default. Any other conditional on
 * `instanceof Error` is left for a person, and reported.
 *
 * It adds only the names it used to the file's import from `error-utils`
 * (creating `import { … } from '@/lib/error-utils'` when there is none), and
 * leaves alone a file that defines its own `getErrorMessage` (the door itself
 * among them). In a file that defines its own `toError`, the logger form is
 * left alone. Tests and mocks are skipped.
 *
 * One batch at a time (§5.3, Phase 12a–12e), on the tip of `main`:
 *
 *   npx tsx scripts/codemods/error-message.ts [--dry-run] <dir or file> …
 *
 * Paths are taken relative to the current directory. Deleted with the last
 * batch, when the ESLint rule takes over.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

export type RewriteKind = 'string' | 'literal' | 'logger'

export interface FileResult {
  /** The new source; equal to the input when nothing changed. */
  text: string
  changed: boolean
  /** Why the file was left whole, when it was. */
  skipped?: 'defines-getErrorMessage'
  rewrites: Record<RewriteKind, number>
  /** `instanceof Error` conditionals of another shape, with their line. */
  leftForHand: { line: number; text: string }[]
  /** Names added to the import. */
  imported: string[]
}

const IMPORT_PATH = '@/lib/error-utils'
const DEFAULT_FALLBACK = 'Unknown error'
const SOURCE_EXTENSIONS = ['.ts', '.tsx']
const SKIPPED_DIRECTORIES = new Set(['node_modules', '__tests__', '__mocks__', '.next', 'dist', 'build'])

function scriptKindFor(fileName: string): ts.ScriptKind {
  return fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
}

function unwrapParens(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isParenthesizedExpression(current)) current = current.expression
  return current
}

/** An expression safe to name twice: `this`, an identifier, or a property chain of them. */
function isPlainReference(node: ts.Expression): boolean {
  if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword) return true
  if (ts.isPropertyAccessExpression(node)) return isPlainReference(node.expression)
  return false
}

function sameReference(a: ts.Expression, b: ts.Expression, file: ts.SourceFile): boolean {
  const strip = (s: string) => s.replace(/\s+/g, '')
  return strip(a.getText(file)) === strip(b.getText(file))
}

/** The `x` of `x instanceof Error`, or null. */
function instanceofErrorSubject(condition: ts.Expression): ts.Expression | null {
  const test = unwrapParens(condition)
  if (!ts.isBinaryExpression(test)) return null
  if (test.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword) return null
  if (!ts.isIdentifier(test.right) || test.right.text !== 'Error') return null
  return test.left
}

function definesName(file: ts.SourceFile, name: string): boolean {
  let found = false
  const visit = (node: ts.Node): void => {
    if (found) return
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      node.name.text === name
    ) {
      found = true
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/** Local names bound by the file's imports. */
function importedNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue
    const clause = statement.importClause
    if (clause.name) names.add(clause.name.text)
    const bindings = clause.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) names.add(element.name.text)
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      names.add(bindings.name.text)
    }
  }
  return names
}

interface Edit {
  start: number
  end: number
  text: string
}

function applyEdits(text: string, edits: Edit[]): string {
  let out = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  }
  return out
}

/** The edit that brings `names` into scope from `error-utils`. */
function importEdit(file: ts.SourceFile, names: string[]): Edit {
  const imports = file.statements.filter(ts.isImportDeclaration)

  // Merge into an existing value import from error-utils.
  for (const decl of imports) {
    const spec = decl.moduleSpecifier
    if (!ts.isStringLiteral(spec) || !/(^|\/)error-utils$/.test(spec.text)) continue
    const clause = decl.importClause
    if (!clause || clause.isTypeOnly) continue
    const bindings = clause.namedBindings
    if (!bindings || !ts.isNamedImports(bindings) || bindings.elements.length === 0) continue
    const last = bindings.elements[bindings.elements.length - 1]
    return { start: last.getEnd(), end: last.getEnd(), text: `, ${names.join(', ')}` }
  }

  const first = imports[0]
  const quote = first && first.moduleSpecifier.getText(file).startsWith('"') ? '"' : "'"
  const semicolon = first ? (first.getText(file).trimEnd().endsWith(';') ? ';' : '') : ';'
  const line = `import { ${names.join(', ')} } from ${quote}${IMPORT_PATH}${quote}${semicolon}`

  if (imports.length > 0) {
    const lastImport = imports[imports.length - 1]
    return { start: lastImport.getEnd(), end: lastImport.getEnd(), text: `\n${line}` }
  }

  // No imports: after any leading directives ('use client', 'use server').
  let afterDirectives = 0
  for (const statement of file.statements) {
    if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) {
      afterDirectives = statement.getEnd()
    } else {
      break
    }
  }
  if (afterDirectives > 0) return { start: afterDirectives, end: afterDirectives, text: `\n\n${line}` }
  return { start: 0, end: 0, text: `${line}\n\n` }
}

function emptyRewrites(): Record<RewriteKind, number> {
  return { string: 0, literal: 0, logger: 0 }
}

/** Rewrite one file's source. Pure: no I/O. */
export function transformErrorMessages(text: string, fileName = 'file.ts'): FileResult {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKindFor(fileName))
  const unchanged: FileResult = { text, changed: false, rewrites: emptyRewrites(), leftForHand: [], imported: [] }

  if (definesName(file, 'getErrorMessage')) return { ...unchanged, skipped: 'defines-getErrorMessage' }
  const ownToError = definesName(file, 'toError')

  const edits: Edit[] = []
  const rewrites = emptyRewrites()
  const leftForHand: FileResult['leftForHand'] = []
  const used = new Set<string>()

  const visit = (node: ts.Node): void => {
    if (ts.isConditionalExpression(node)) {
      const subject = instanceofErrorSubject(node.condition)
      if (subject) {
        const replacement = rewriteConditional(node, subject)
        if (replacement) {
          edits.push({ start: node.getStart(file), end: node.getEnd(), text: replacement.text })
          rewrites[replacement.kind]++
          used.add(replacement.kind === 'logger' ? 'toError' : 'getErrorMessage')
          return // nothing to rewrite inside a rewritten conditional
        }
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file))
        leftForHand.push({ line: line + 1, text: node.getText(file).replace(/\s+/g, ' ') })
      }
    }
    ts.forEachChild(node, visit)
  }

  const rewriteConditional = (
    node: ts.ConditionalExpression,
    subject: ts.Expression,
  ): { kind: RewriteKind; text: string } | null => {
    if (!isPlainReference(subject)) return null
    const ref = subject.getText(file)
    const whenTrue = unwrapParens(node.whenTrue)
    const whenFalse = unwrapParens(node.whenFalse)

    // e instanceof Error ? e : undefined
    if (sameReference(whenTrue, subject, file)) {
      if (ownToError) return null
      if (ts.isIdentifier(whenFalse) && whenFalse.text === 'undefined') {
        return { kind: 'logger', text: `toError(${ref})` }
      }
      return null
    }

    // e instanceof Error ? e.message : …
    if (
      !ts.isPropertyAccessExpression(whenTrue) ||
      whenTrue.name.text !== 'message' ||
      !sameReference(whenTrue.expression, subject, file)
    ) {
      return null
    }
    if (
      ts.isCallExpression(whenFalse) &&
      ts.isIdentifier(whenFalse.expression) &&
      whenFalse.expression.text === 'String' &&
      whenFalse.arguments.length === 1 &&
      sameReference(whenFalse.arguments[0], subject, file)
    ) {
      return { kind: 'string', text: `getErrorMessage(${ref})` }
    }
    if (ts.isStringLiteral(whenFalse) || ts.isNoSubstitutionTemplateLiteral(whenFalse)) {
      if (whenFalse.text === DEFAULT_FALLBACK) return { kind: 'literal', text: `getErrorMessage(${ref})` }
      return { kind: 'literal', text: `getErrorMessage(${ref}, ${whenFalse.getText(file)})` }
    }
    return null
  }

  visit(file)
  if (edits.length === 0) return { ...unchanged, leftForHand }

  const bound = importedNames(file)
  const missing = ['getErrorMessage', 'toError'].filter((name) => used.has(name) && !bound.has(name))
  if (missing.length > 0) edits.push(importEdit(file, missing))

  return { text: applyEdits(text, edits), changed: true, rewrites, leftForHand, imported: missing }
}

function isTestFile(name: string): boolean {
  return /\.(test|spec)\.[^.]+$/.test(name) || name.endsWith('.d.ts')
}

/** The source files under each path (a directory or a file), sorted, tests and mocks left out. */
export function listCodemodFiles(paths: readonly string[]): string[] {
  const out = new Set<string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(full)
      } else if (
        entry.isFile() &&
        SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext)) &&
        !isTestFile(entry.name)
      ) {
        out.add(full)
      }
    }
  }
  for (const p of paths) {
    const stat = fs.statSync(p)
    if (stat.isDirectory()) walk(p)
    else if (stat.isFile()) out.add(p)
  }
  return [...out].sort()
}

export interface BatchResult {
  files: Record<string, FileResult>
  changed: string[]
  skipped: string[]
  rewrites: Record<RewriteKind, number>
  leftForHand: number
}

/** Run one batch over `paths`; writes the files unless `dryRun`. */
export function runErrorMessageCodemod(paths: readonly string[], options: { dryRun?: boolean } = {}): BatchResult {
  const result: BatchResult = { files: {}, changed: [], skipped: [], rewrites: emptyRewrites(), leftForHand: 0 }
  for (const file of listCodemodFiles(paths)) {
    const before = fs.readFileSync(file, 'utf8')
    const after = transformErrorMessages(before, file)
    result.files[file] = after
    if (after.skipped) result.skipped.push(file)
    result.leftForHand += after.leftForHand.length
    if (!after.changed) continue
    result.changed.push(file)
    for (const kind of Object.keys(after.rewrites) as RewriteKind[]) result.rewrites[kind] += after.rewrites[kind]
    if (!options.dryRun) fs.writeFileSync(file, after.text)
  }
  return result
}

function main(argv: string[]): number {
  const dryRun = argv.includes('--dry-run')
  const paths = argv.filter((a) => a !== '--dry-run')
  if (paths.length === 0) {
    console.error('Usage: npx tsx scripts/codemods/error-message.ts [--dry-run] <dir or file> …')
    return 2
  }
  const result = runErrorMessageCodemod(paths, { dryRun })
  for (const file of result.changed) {
    const r = result.files[file]
    console.log(`${dryRun ? 'would change' : 'changed'} ${file}: ${r.rewrites.string} String, ${r.rewrites.literal} literal, ${r.rewrites.logger} logger`)
  }
  for (const file of result.skipped) console.log(`skipped ${file}: defines its own getErrorMessage`)
  for (const [file, r] of Object.entries(result.files)) {
    for (const left of r.leftForHand) console.log(`left for hand ${file}:${left.line}: ${left.text.slice(0, 160)}`)
  }
  console.log(
    `${result.changed.length} files; ${result.rewrites.string} String, ${result.rewrites.literal} literal, ` +
      `${result.rewrites.logger} logger rewrites; ${result.leftForHand} left for hand; ${result.skipped.length} skipped.`,
  )
  return 0
}

if (/codemods[\\/]error-message\.ts$/.test(process.argv[1] ?? '')) {
  process.exitCode = main(process.argv.slice(2))
}
