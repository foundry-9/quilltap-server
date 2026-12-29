/**
 * The one walker for grep-tests: tests that read the source tree and fail when
 * a pattern appears (or grows) where it should not.
 *
 * Files come from `git ls-files --cached --others --exclude-standard`, so
 * `.gitignore` is the one ignore list (`node_modules`, `dist`, coverage,
 * plugin installs and agent worktrees never appear) and a new file that is not
 * yet staged is still scanned. The listing runs once per Jest worker.
 *
 * A grep-test states its roots, allowlists and patterns and nothing else; it
 * does not walk directories itself. See "Grep-tests" in TESTING_GUIDE.md.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const REPO_ROOT: string = path.resolve(__dirname, '..', '..')

export interface SourceQuery {
  /** Repo-relative directories or files: `['lib', 'vite.config.mts']`; `'.'` is the whole repository. */
  roots: readonly string[]
  /** File extensions to keep, with the dot. Default `['.ts', '.tsx']`. */
  extensions?: readonly string[]
  /** Keep tests and mocks (`__tests__`, `__mocks__`, `*.test.*`, `*.spec.*`). Default false. */
  includeTests?: boolean
  /** Repo-relative path prefixes to drop, or patterns tested against the repo-relative path. */
  exclude?: readonly (string | RegExp)[]
}

export interface SourceFile {
  rel: string
  abs: string
  text: string
}

let trackedAndNew: string[] | null = null

function allRepoFiles(): string[] {
  if (trackedAndNew === null) {
    const out = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    )
    const seen = new Set<string>()
    for (const rel of out.split('\0')) {
      if (rel && !seen.has(rel) && fs.existsSync(path.join(REPO_ROOT, rel))) seen.add(rel)
    }
    trackedAndNew = [...seen].sort()
  }
  return trackedAndNew
}

function isTestPath(rel: string): boolean {
  const segments = rel.split('/')
  if (segments.some((s) => s === '__tests__' || s === '__mocks__')) return true
  return /\.(test|spec)\.[^/]+$/.test(segments[segments.length - 1])
}

function underRoot(rel: string, root: string): boolean {
  const clean = root.replace(/\/+$/, '')
  if (clean === '.') return true
  return rel === clean || rel.startsWith(clean + '/')
}

/** Repo-relative paths, sorted, with `/` separators. */
export function listSourceFiles(q: SourceQuery): string[] {
  const extensions = q.extensions ?? ['.ts', '.tsx']
  const exclude = q.exclude ?? []
  return allRepoFiles().filter((rel) => {
    if (!q.roots.some((root) => underRoot(rel, root))) return false
    if (!extensions.some((ext) => rel.endsWith(ext))) return false
    if (!q.includeTests && isTestPath(rel)) return false
    return !exclude.some((ex) => (typeof ex === 'string' ? underRoot(rel, ex) : ex.test(rel)))
  })
}

export function readSourceFiles(q: SourceQuery): SourceFile[] {
  const out: SourceFile[] = []
  for (const rel of listSourceFiles(q)) {
    const abs = path.join(REPO_ROOT, rel)
    try {
      out.push({ rel, abs, text: fs.readFileSync(abs, 'utf8') })
    } catch (error) {
      // A file listed a moment ago may be gone: another suite's temporary
      // probe file, deleted between the listing and this read. Skip it.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return out
}

/** Characters after which a `/` begins a regular-expression literal, not a division. */
const REGEX_PRECEDERS = '(,=:[!&|?{};+-*%<>~^'

/** A keyword that does the same, at the end of the text before the `/`. */
const KEYWORD_BEFORE_REGEX = /(?<![\w$.])(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield|instanceof)\s*$/

/** A keyword whose parentheses are followed by a statement, at the end of the text before the `(`. */
const KEYWORD_BEFORE_CONDITION = /(?<![\w$.])(?:if|while|for(?:\s+await)?|with)\s*$/

/**
 * Removes `//` and block comments outside string, template and regular-expression
 * literals, replacing each with spaces and keeping newlines, so a failure can still
 * cite a line number.
 */
export function stripComments(text: string): string {
  let stripped = strippedByText.get(text)
  if (stripped === undefined) {
    stripped = stripCommentsUncached(text)
    strippedByText.set(text, stripped)
  }
  return stripped
}

/**
 * A grep-test usually strips the same files in several of its cases. The
 * function is pure, so one answer per text serves the whole test file (Jest
 * gives each test file its own copy of this module, and so of this map).
 */
const strippedByText = new Map<string, string>()

function stripCommentsUncached(text: string): string {
  // Only comments change, so the output is built from slices of the input:
  // everything since `copiedTo` is copied whole when the next comment starts.
  // A hundred grep-tests each run this over most of the tree, so it is written
  // for speed: no per-character append and no per-character regular expression.
  const parts: string[] = []
  let copiedTo = 0
  let i = 0
  const n = text.length
  // Each open template literal records the brace depth of its `${` expressions.
  const templates: number[] = []
  let braceDepth = 0
  let lastSignificant = ''
  // For each open parenthesis, whether it holds the condition of a statement, and
  // the same of the last one closed: after `if (x)` a `/` begins an expression.
  const conditions: boolean[] = []
  let closedCondition = false

  const blankTo = (end: number) => {
    parts.push(text.slice(copiedTo, i), text.slice(i, end).replace(/[^\n]/g, ' '))
    copiedTo = end
    i = end
  }

  while (i < n) {
    const c = text[i]
    const next = text[i + 1]

    if (c === '/' && next === '/') {
      let end = text.indexOf('\n', i)
      if (end === -1) end = n
      blankTo(end)
      continue
    }
    if (c === '/' && next === '*') {
      let end = text.indexOf('*/', i + 2)
      end = end === -1 ? n : end + 2
      blankTo(end)
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < n && text[j] !== c && text[j] !== '\n') {
        if (text[j] === '\\') j++
        j++
      }
      i = Math.min(j + 1, n)
      lastSignificant = c
      continue
    }
    if (c === '`') {
      // A template literal: skip to the closing backtick or the first `${`.
      let j = i + 1
      while (j < n && text[j] !== '`' && !(text[j] === '$' && text[j + 1] === '{')) {
        if (text[j] === '\\') j++
        j++
      }
      if (text[j] === '$') {
        templates.push(braceDepth)
        braceDepth++
        j += 2
      } else {
        j = Math.min(j + 1, n)
      }
      i = j
      lastSignificant = '`'
      continue
    }
    if (c === '(') {
      // The last letter of each keyword; it spares nearly every other parenthesis the expression.
      conditions.push(
        lastSignificant !== '' &&
          'erfth'.includes(lastSignificant) &&
          KEYWORD_BEFORE_CONDITION.test(text.slice(Math.max(0, i - 20), i)),
      )
    }
    if (c === ')') closedCondition = conditions.pop() ?? false
    if (c === '{') braceDepth++
    if (c === '}') {
      braceDepth--
      if (templates.length > 0 && templates[templates.length - 1] === braceDepth) {
        // The expression closed; resume the template text after it.
        templates.pop()
        let j = i + 1
        while (j < n && text[j] !== '`' && !(text[j] === '$' && text[j + 1] === '{')) {
          if (text[j] === '\\') j++
          j++
        }
        if (text[j] === '$') {
          templates.push(braceDepth)
          braceDepth++
          j += 2
        } else {
          j = Math.min(j + 1, n)
        }
        i = j
        lastSignificant = '`'
        continue
      }
    }
    if (
      c === '/' &&
      (lastSignificant === '' ||
        REGEX_PRECEDERS.includes(lastSignificant) ||
        (lastSignificant === ')' && closedCondition) ||
        KEYWORD_BEFORE_REGEX.test(text.slice(Math.max(0, i - 20), i)))
    ) {
      // A regular-expression literal: skip it whole so quotes inside it do not open a string.
      let j = i + 1
      let inClass = false
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\') {
          j += 2
          continue
        }
        if (text[j] === '[') inClass = true
        else if (text[j] === ']') inClass = false
        else if (text[j] === '/' && !inClass) break
        j++
      }
      if (text[j] === '/') {
        j++
        while (j < n && isAsciiLetter(text.charCodeAt(j))) j++
        i = j
        lastSignificant = '/'
        continue
      }
    }
    if (!isWhitespace(c)) lastSignificant = c
    i++
  }
  parts.push(text.slice(copiedTo))
  return parts.join('')
}

/**
 * What a stylesheet's comment marker may stand in without opening a comment: a
 * quoted string, an address with no quotes, an escaped character. Then the comment.
 */
const CSS_LITERAL_OR_COMMENT =
  /"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|\burl\(\s*[^\s"')][^)]*\)|\\[\s\S]|\/\*[\s\S]*?(?:\*\/|$)/gi

/**
 * Removes the comments of a stylesheet, as `stripComments` does those of code:
 * each becomes spaces, the line breaks stay, and a marker inside a quoted string
 * opens nothing. CSS has no `//` comments, so code's stripper is wrong for it.
 */
export function stripCssComments(text: string): string {
  return text.replace(CSS_LITERAL_OR_COMMENT, (found) =>
    found.startsWith('/*') ? found.replace(/[^\n]/g, ' ') : found,
  )
}

function isAsciiLetter(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90)
}

/** `/\s/.test(c)` for one character, without running a regular expression on nearly all of them. */
function isWhitespace(c: string): boolean {
  const code = c.charCodeAt(0)
  if (code > 32 && code < 127) return false
  if (code === 32 || code === 10 || code === 9 || code === 13) return true
  return /\s/.test(c)
}

export interface BaselineComparison {
  /** In the tree, not in the baseline. */
  added: string[]
  /** In both, with a higher count in the tree. */
  grown: string[]
  /** In both, with a lower count in the tree. */
  shrunk: string[]
  /** In the baseline, no longer in the tree (or at zero). */
  gone: string[]
}

/**
 * The one shape for a fence that tolerates known violations: `found` and
 * `baseline` are `{ file: count }`. Added and grown are new violations (fix
 * them); shrunk and gone are stale baseline entries (remove them in the same
 * commit), so the baseline always equals the tree.
 */
export function compareWithBaseline(
  found: Record<string, number>,
  baseline: Record<string, number>,
): BaselineComparison {
  const result: BaselineComparison = { added: [], grown: [], shrunk: [], gone: [] }
  for (const [file, count] of Object.entries(found)) {
    if (count <= 0) continue
    const base = baseline[file]
    if (base === undefined) result.added.push(file)
    else if (count > base) result.grown.push(file)
    else if (count < base) result.shrunk.push(file)
  }
  for (const [file, base] of Object.entries(baseline)) {
    if (base > 0 && !((found[file] ?? 0) > 0)) result.gone.push(file)
  }
  for (const list of Object.values(result)) list.sort()
  return result
}
