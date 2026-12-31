/**
 * The one way to write a fence: a test that searches the source tree for what
 * only one door may do, and fails when it appears anywhere else.
 *
 * A fence is a table entry. `defineFence` registers its Jest cases, so what
 * makes a fence worth having cannot be left out: it fails when a root holds
 * nothing, when a file it must see is not in the scan, on a new or grown match,
 * on an allowance or a baseline line that is no longer needed, on a reason that
 * says nothing, and on a pattern that does not catch its own samples. `catches`
 * and `passes` are not optional and not empty, so a fence with no planted case
 * does not compile. See "Grep-tests" in TESTING_GUIDE.md.
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { compareWithBaseline, listSourceFiles, REPO_ROOT, stripComments } from './source-tree'

export interface FenceFile {
  rel: string
  text: string
  /** `text` with its comments blanked. Offsets and line numbers are those of `text`. */
  code: string
  ast(): ts.SourceFile
}

export interface Hit {
  line: number
  text: string
  /** The name of the enclosing function, for an allowance by `file#function`. */
  within?: string
}

/**
 * Why a place may match. With `matches`, it covers exactly that many, so that a
 * new match in a long function that is already allowed is not covered with the rest.
 */
export type Allowance = string | { readonly reason: string; readonly matches: number }

export interface Fence {
  name: string
  /** What to write instead, for the failure message. */
  door: string
  /** Repo-relative directories or files. Each must hold at least one file of the scan. */
  roots: readonly string[]
  /** File extensions to scan, with the dot. Default `['.ts', '.tsx']`. */
  extensions?: readonly string[]
  /** Repo-relative path prefixes to leave out, or patterns tested against the path. Tests are always left out. */
  exclude?: readonly (string | RegExp)[]
  /** Files that must be in the scan, so that a wrong root cannot pass. */
  sees: readonly [string, ...string[]]
  /** Patterns run over the code without its comments, or a function that says where the matches are. */
  find: RegExp | readonly RegExp[] | ((file: FenceFile) => Hit[])
  /** `file` or `file#function` to the reason it may match. Each must still match. */
  allowed?: Readonly<Record<string, Allowance>>
  /** Known debts per file. Only shrinks. */
  baseline?: Readonly<Record<string, number>>
  /** Source the fence must catch, and source it must let through. */
  catches: readonly [string, ...string[]]
  passes: readonly [string, ...string[]]
}

/** One case of a fence. `run` throws, with a message to act on, when the fence does not hold. */
export interface FenceCase {
  title: string
  run(): void
}

// ─── Files ───────────────────────────────────────────────────────────────────

const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  '.tsx': ts.ScriptKind.TSX,
  '.js': ts.ScriptKind.JS,
  '.mjs': ts.ScriptKind.JS,
  '.cjs': ts.ScriptKind.JS,
  '.jsx': ts.ScriptKind.JSX,
}

function fenceFile(rel: string, text: string): FenceFile {
  let tree: ts.SourceFile | undefined
  return {
    rel,
    text,
    get code() {
      return stripComments(text)
    },
    ast() {
      tree ??= ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, SCRIPT_KINDS[path.extname(rel)] ?? ts.ScriptKind.TS)
      return tree
    },
  }
}

/** Each file is read once per test file, however many fences look at it. `null`: gone since the listing. */
const filesByRel = new Map<string, FenceFile | null>()

function readFenceFile(rel: string): FenceFile | null {
  let file = filesByRel.get(rel)
  if (file === undefined) {
    try {
      file = fenceFile(rel, fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      file = null
    }
    filesByRel.set(rel, file)
  }
  return file
}

function filesOf(fence: Fence): FenceFile[] {
  return listSourceFiles({ roots: fence.roots, extensions: fence.extensions, exclude: fence.exclude })
    .map(readFenceFile)
    .filter((file): file is FenceFile => file !== null)
}

// ─── Matches ─────────────────────────────────────────────────────────────────

function lineAt(code: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (code.charCodeAt(i) === 10) line++
  return line
}

/** The match at `index` of `file.code`, as a hit. For the `find` functions, too. */
export function hitAt(file: FenceFile, index: number, length: number): Hit {
  return {
    line: lineAt(file.code, index),
    text: file.code.slice(index, index + Math.min(length, 140)).replace(/\s+/g, ' ').trim(),
  }
}

/**
 * The name of the innermost named function around an offset: a declaration, a
 * method, or a function given to a name or a property. A callback with no name
 * belongs to the function it stands in. `undefined` at the top of the module.
 */
export function enclosingFunction(file: FenceFile, index: number): string | undefined {
  let name: string | undefined
  const visit = (node: ts.Node): void => {
    if (index < node.getStart() || index >= node.end) return
    if (ts.isFunctionLike(node)) name = functionName(node) ?? name
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(file.ast(), visit)
  return name
}

/**
 * The code of the function of the module, or the method of its class, that an
 * offset is in, with the callbacks and local functions inside it: for a fence
 * that asks whether a match stands with the question that must come first.
 */
export function outermostFunction(file: FenceFile, index: number): string {
  const holds = (node: ts.Node): boolean => index >= node.getStart() && index < node.end
  const tree = file.ast()
  let around: ts.Node = tree.statements.find(holds) ?? tree
  if (ts.isClassDeclaration(around)) around = around.members.find(holds) ?? around
  return file.code.slice(around.getStart(), around.end)
}

function functionName(node: ts.SignatureDeclaration): string | undefined {
  if (ts.isConstructorDeclaration(node)) return 'constructor'
  if (node.name) return node.name.getText()
  const holder = node.parent
  if (
    (ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) &&
    holder.initializer === node
  ) {
    return holder.name.getText()
  }
  return undefined
}

function hitsOf(fence: Fence, file: FenceFile, named: boolean): Hit[] {
  if (typeof fence.find === 'function') return fence.find(file)
  const hits: Hit[] = []
  for (const pattern of fence.find instanceof RegExp ? [fence.find] : fence.find) {
    const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
    for (const match of file.code.matchAll(new RegExp(pattern.source, flags))) {
      const hit = hitAt(file, match.index, match[0].length)
      if (named) hit.within = enclosingFunction(file, match.index)
      hits.push(hit)
    }
  }
  return hits.sort((a, b) => a.line - b.line)
}

interface Scan {
  /** Matches that no allowance covers, by file. */
  open: Map<string, Hit[]>
  /** The matches each allowance covered. One that covered none has no entry. */
  used: Map<string, { rel: string; hits: Hit[] }>
}

function scan(fence: Fence): Scan {
  const allowed = fence.allowed ?? {}
  const byFunction = new Set(Object.keys(allowed).filter((key) => key.includes('#')).map((key) => key.split('#')[0]))
  const open = new Map<string, Hit[]>()
  const used: Scan['used'] = new Map()
  for (const file of filesOf(fence)) {
    const left = hitsOf(fence, file, byFunction.has(file.rel)).filter((hit) => {
      const key = [`${file.rel}#${hit.within}`, file.rel].find((candidate) => Object.hasOwn(allowed, candidate))
      if (key === undefined) return true
      const covered = used.get(key)
      if (covered) covered.hits.push(hit)
      else used.set(key, { rel: file.rel, hits: [hit] })
      return false
    })
    if (left.length > 0) open.set(file.rel, left)
  }
  return { open, used }
}

// ─── The cases ───────────────────────────────────────────────────────────────

const MATCHES_SHOWN = 5

function describeHits(rel: string, hits: readonly Hit[]): string {
  const lines = hits
    .slice(0, MATCHES_SHOWN)
    .map((hit) => `    ${rel}:${hit.line}${hit.within ? ` (in ${hit.within})` : ''}: ${hit.text}`)
  if (hits.length > MATCHES_SHOWN) lines.push(`    … and ${hits.length - MATCHES_SHOWN} more`)
  return lines.join('\n')
}

/** Throws when there is anything to report. */
function refuse(fence: Fence, heading: string, found: readonly string[]): void {
  if (found.length > 0) throw new Error(`[${fence.name}] ${heading}\n${found.join('\n')}`)
}

const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length

/** Any glob will do: a stripper that takes its `/*` for a comment loses the code up to the `*\/` after the sample. */
const afterAGlob = (sample: string): string => `const glob = 'Tools/*.tool.json'\n${sample}\n/* the end */\n`

const inAComment = (sample: string): string =>
  sample
    .split('\n')
    .map((line) => `// ${line}`)
    .join('\n')

/** The cases of a fence, for `defineFence` and for the helper's own test. */
export function fenceCases(fence: Fence): FenceCase[] {
  let scanned: Scan | undefined
  const result = (): Scan => (scanned ??= scan(fence))
  const baseline = fence.baseline ?? {}
  /** The allowances whose stated number is not the tree's, `more` or fewer. One that matches nothing is stale instead. */
  const miscounted = (more: boolean): string[] =>
    Object.entries(fence.allowed ?? {}).flatMap(([key, allowance]) => {
      const covered = result().used.get(key)
      if (typeof allowance === 'string' || !covered) return []
      const found = covered.hits.length
      if (more ? found <= allowance.matches : found >= allowance.matches) return []
      return [`  ${key}: ${found} (states ${allowance.matches})\n${describeHits(covered.rel, covered.hits)}`]
    })
  const counts = (): Record<string, number> =>
    Object.fromEntries([...result().open].map(([rel, hits]) => [rel, hits.length]))

  // A sample stands in the first root, for a `find` that looks at the path.
  const root = fence.roots[0] === '.' ? '' : `${fence.roots[0].replace(/\/+$/, '')}/`
  const samplePath = path.extname(root.slice(0, -1)) ? root.slice(0, -1) : `${root}planted${fence.extensions?.[0] ?? '.ts'}`
  const caught = (source: string): boolean => hitsOf(fence, fenceFile(samplePath, source), false).length > 0

  return [
    {
      title: 'the scan sees its files',
      run() {
        // Both at once: a wrong root is often why a file is missing.
        const seen = new Set(filesOf(fence).map((file) => file.rel))
        const empty = fence.roots.filter(
          (r) => listSourceFiles({ roots: [r], extensions: fence.extensions, exclude: fence.exclude }).length === 0,
        )
        const unseen = fence.sees.filter((rel) => !seen.has(rel))
        refuse(fence, 'The scan is not what it should be: check `roots`, `extensions` and `exclude`.', [
          ...empty.map((r) => `  A root holds no file of the scan: ${r}`),
          ...unseen.map((rel) => `  A file the fence must see is not in the scan: ${rel}`),
        ])
      },
    },
    {
      title: 'nothing goes round the door',
      run() {
        const { open } = result()
        const found = counts()
        const { added, grown } = compareWithBaseline(found, baseline)
        refuse(
          fence,
          `A match outside the door. Use ${fence.door}.`,
          [...added, ...grown]
            .sort()
            .map((rel) => `  ${rel}: ${found[rel]} (baseline ${baseline[rel] ?? 0})\n${describeHits(rel, open.get(rel) ?? [])}`),
        )
        refuse(fence, `An allowance covers more matches than it states. Use ${fence.door}.`, miscounted(true))
      },
    },
    {
      title: 'every allowance and baseline line is still needed',
      run() {
        const found = counts()
        const { shrunk, gone } = compareWithBaseline(found, baseline)
        refuse(
          fence,
          'Fewer matches than the baseline: lower it to the tree in this commit.',
          [
            ...[...shrunk, ...gone].sort(),
            ...Object.keys(baseline).filter((rel) => baseline[rel] <= 0),
          ].map((rel) => `  ${rel}: ${found[rel] ?? 0} (baseline ${baseline[rel]})`),
        )
        const { used } = result()
        refuse(
          fence,
          'An allowance no longer matches: delete it, so it cannot be used again.',
          Object.keys(fence.allowed ?? {}).filter((key) => !used.has(key)).map((key) => `  ${key}`),
        )
        refuse(fence, 'An allowance covers fewer matches than it states: lower the number.', miscounted(false))
      },
    },
    {
      title: 'every allowance has a reason',
      run() {
        refuse(
          fence,
          'A reason has at least three words.',
          Object.entries(fence.allowed ?? {})
            .map(([key, allowance]) => [key, typeof allowance === 'string' ? allowance : allowance.reason] as const)
            .filter(([, reason]) => wordsIn(reason) < 3)
            .map(([key, reason]) => `  ${key}: '${reason}'`),
        )
      },
    },
    {
      title: 'catches what it must, and lets the door through',
      run() {
        refuse(fence, 'A sample it must catch is not caught.', fence.catches.filter((s) => !caught(s)))
        refuse(fence, 'A sample is lost after a string that holds a glob.', fence.catches.filter((s) => !caught(afterAGlob(s))))
        refuse(fence, 'A sample inside a comment is caught.', fence.catches.filter((s) => caught(inAComment(s))))
        refuse(fence, 'A sample it must let through is caught.', fence.passes.filter((s) => caught(s)))
      },
    },
  ]
}

/** Registers the Jest cases of a fence. */
export function defineFence(fence: Fence): void {
  describe(`fence: ${fence.name}`, () => {
    for (const { title, run } of fenceCases(fence)) it(title, run)
  })
}
