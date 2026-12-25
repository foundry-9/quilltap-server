/**
 * The pure parts of the Angular app's source gates (5.0 port, spec 2 §5.8),
 * tested and run by `__tests__/unit/web-gates/source-gates.test.ts`:
 * browser-safe imports, no twin of a `lib/` module, no component styles, and
 * one reader each of `window.quilltap`, the document title and `localStorage`.
 * Each takes source text and answers with findings, so a planted violation is
 * a string in a test and never a file in the tree.
 */

import { builtinModules } from 'node:module'

import { readAngularFile } from '../../web/scripts/lib/templates'
import { emittedText, parseImports, resolveSpecifier } from './import-graph'
import { stripComments } from './source-tree'

// ---------------------------------------------------------------------------
// Browser-safe imports
// ---------------------------------------------------------------------------

const NODE_BUILTINS = new Set(builtinModules.filter((name) => !name.startsWith('_')))

/** Why a package may not be in the browser bundle, or null when it may. */
export function forbiddenPackage(spec: string): string | null {
  if (spec.startsWith('node:')) return 'a Node built-in'
  const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
  if (NODE_BUILTINS.has(name)) return 'a Node built-in'
  if (name === 'better-sqlite3' || name === 'better-sqlite3-multiple-ciphers') return 'the database driver'
  if (name === 'react' || name === 'react-dom' || name === 'next' || name === 'scheduler') return 'React'
  if (/^@tanstack\/react-/.test(name) || name === '@lexical/react' || name === 'react-markdown' || name === 'react-syntax-highlighter') return 'React'
  if (/^@dnd-kit\//.test(name)) return 'React'
  return null
}

const FORBIDDEN_FILES: { pattern: RegExp; why: string }[] = [
  { pattern: /^lib\/database\//, why: 'the database' },
  { pattern: /^lib\/repositories\//, why: 'a repository' },
  { pattern: /^lib\/plugins\/[^/]*registry[^/]*\.ts$/, why: 'a plugin registry' },
  { pattern: /^lib\/plugins\/provider-(catalogue|door|target)\.ts$/, why: 'a plugin registry' },
  { pattern: /^lib\/profiles\/routes\//, why: 'the profile routes, which read the plugin registries' },
]

/** Why a project file may not be in the browser bundle, or null when it may. */
export function forbiddenFile(rel: string): string | null {
  return FORBIDDEN_FILES.find((entry) => entry.pattern.test(rel))?.why ?? null
}

export interface UnsafeChain {
  /** From a file of the Angular app to the module at fault. */
  chain: string[]
  /** What the last module is, or imports: `'node:fs' (a Node built-in)`. */
  reach: string
}

/**
 * Every way the files of `starts` reach something a browser cannot load,
 * along the imports the compiler emits (a type-only import is erased, as the
 * bundler erases it; a lazy `import()` is followed, as the bundler follows
 * it). One chain, the shortest, per start file and fault. `textOf` returns a
 * project file's text, or null when there is no such file.
 */
export function browserUnsafeChains(
  starts: readonly string[],
  known: ReadonlySet<string>,
  textOf: (rel: string) => string | null,
): UnsafeChain[] {
  const imports = new Map<string, { files: string[]; packages: string[] }>()
  const importsOf = (rel: string) => {
    let found = imports.get(rel)
    if (found === undefined) {
      found = { files: [], packages: [] }
      const text = /\.(ts|tsx|mts|cts)$/.test(rel) && !rel.endsWith('.d.ts') ? textOf(rel) : null
      if (text !== null) {
        for (const site of parseImports(rel, emittedText(rel, text))) {
          const to = resolveSpecifier(site.spec, rel, known)
          if (to !== null) found.files.push(to)
          else if (!site.spec.startsWith('.') && !site.spec.startsWith('@/') && !site.spec.startsWith('@web/')) found.packages.push(site.spec)
        }
      }
      imports.set(rel, found)
    }
    return found
  }

  const out: UnsafeChain[] = []
  for (const start of starts) {
    const parent = new Map<string, string | null>([[start, null]])
    const queue = [start]
    const reported = new Set<string>()
    const chainTo = (rel: string) => {
      const chain: string[] = []
      for (let at: string | null = rel; at !== null; at = parent.get(at) ?? null) chain.unshift(at)
      return chain
    }
    while (queue.length > 0) {
      const rel = queue.shift()!
      const fileFault = rel === start ? null : forbiddenFile(rel)
      if (fileFault !== null) {
        if (!reported.has(rel)) out.push({ chain: chainTo(rel), reach: `${rel} (${fileFault})` })
        reported.add(rel)
        continue // what it imports in turn is the same fault
      }
      const { files, packages } = importsOf(rel)
      for (const spec of packages) {
        const why = forbiddenPackage(spec)
        if (why === null || reported.has(`${rel}\0${spec}`)) continue
        reported.add(`${rel}\0${spec}`)
        out.push({ chain: chainTo(rel), reach: `'${spec}' (${why})` })
      }
      for (const next of files) {
        if (!parent.has(next)) {
          parent.set(next, rel)
          queue.push(next)
        }
      }
    }
  }
  return out
}

export function describeChain(found: UnsafeChain): string {
  return `${found.chain[0]} reaches ${found.reach}:\n    ${found.chain.join('\n    → ')}`
}

// ---------------------------------------------------------------------------
// No twin
// ---------------------------------------------------------------------------

/** A file under `web/` and a `lib/` module sharing this many exported function names is a copy. */
export const TWIN_THRESHOLD = 3

const EXPORTED_FUNCTION = [
  /^export\s+(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm,
  /^export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:async\s*)?(?:\(|function\b|<[A-Za-z_$]|[A-Za-z_$][\w$]*\s*=>)/gm,
]

/** The names of the functions a module exports (declarations and `const` functions). */
export function exportedFunctionNames(text: string): string[] {
  const code = stripComments(text)
  const names = new Set<string>()
  for (const pattern of EXPORTED_FUNCTION) {
    for (const match of code.matchAll(new RegExp(pattern.source, pattern.flags))) names.add(match[1])
  }
  return [...names].sort()
}

export interface Twin {
  web: string
  lib: string
  shared: string[]
}

/** Each pair of a `web/` file and a `lib/` module that share at least `threshold` exported function names. */
export function findTwins(
  webFiles: readonly { rel: string; text: string }[],
  libFiles: readonly { rel: string; text: string }[],
  threshold = TWIN_THRESHOLD,
): Twin[] {
  const byName = new Map<string, string[]>()
  for (const file of libFiles) {
    for (const name of exportedFunctionNames(file.text)) byName.set(name, [...(byName.get(name) ?? []), file.rel])
  }
  const twins: Twin[] = []
  for (const file of webFiles) {
    const shared = new Map<string, string[]>()
    for (const name of exportedFunctionNames(file.text)) {
      for (const lib of byName.get(name) ?? []) shared.set(lib, [...(shared.get(lib) ?? []), name])
    }
    for (const [lib, names] of shared) {
      if (names.length >= threshold) twins.push({ web: file.rel, lib, shared: names })
    }
  }
  return twins.sort((a, b) => (a.web + a.lib < b.web + b.lib ? -1 : 1))
}

// ---------------------------------------------------------------------------
// No component styles (D13)
// ---------------------------------------------------------------------------

/** Decorator properties a component may not have: its look is the shared CSS, its template is inline. */
export const FORBIDDEN_COMPONENT_KEYS = ['styles', 'styleUrl', 'styleUrls', 'templateUrl'] as const

/** `file:line Class has <key>` for each forbidden decorator property. */
export function componentStyleFindings(files: readonly { rel: string; text: string }[]): string[] {
  const out: string[] = []
  for (const file of files) {
    for (const unit of readAngularFile(file.rel, file.text).units) {
      for (const key of unit.metadataKeys) {
        if ((FORBIDDEN_COMPONENT_KEYS as readonly string[]).includes(key)) out.push(`${file.rel}:${unit.line} ${unit.className} has \`${key}\``)
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// One reader each
// ---------------------------------------------------------------------------

export interface OneReader {
  what: string
  /** The one file allowed to match, by its name; it may sit anywhere under `web/src/app/`, and there is one of it. */
  allowedName: string
  patterns: RegExp[]
  instead: string
  /** Whether `lib/` is read too: the browser runs it, and nothing there may do this either. */
  readsLib?: true
}

export const ONE_READERS: OneReader[] = [
  {
    what: 'window.quilltap (the desktop shell bridge)',
    allowedName: 'shell-bridge.service.ts',
    patterns: [/\b(?:window|globalThis|self)\s*(?:[?!]?\.|\[\s*['"`])\s*quilltap\b/, /\)\s*[?!]?\.\s*quilltap\b/],
    instead: 'ask the shell bridge service (spec 2 §5.5)',
  },
  {
    // `node.setTitle(` is left alone: a Lexical link node's title (the hover text of a Markdown link), not the document's.
    what: 'the document title',
    allowedName: 'document-title.service.ts',
    patterns: [/(?:^|[^.\w$]|\b(?:window|globalThis|self|this)\s*[?!]?\.\s*)document\s*[?!]?\.\s*title\b/, /(?<!\bnode\s*)\.\s*setTitle\s*\(/, /import\s*\{[^}]*\bTitle\b[^}]*\}\s*from\s*['"]@angular\/platform-browser['"]/],
    instead: 'the workspace has one writer of the title (spec 2 §5.5)',
    readsLib: true,
  },
  {
    what: 'localStorage',
    allowedName: 'persistent-state.ts',
    patterns: [/\b(?:localStorage|sessionStorage)\b/],
    instead: 'keep a setting with the persistent-state port of usePersistentState; the workspace layout is kept by lib/workspace',
  },
  {
    what: 'the address bar (history writes)',
    allowedName: 'workspace-address.ts',
    patterns: [/\.\s*(?:replaceState|pushState)\s*\(/],
    instead: 'the workspace address has one writer (spec 2 §5.5); open a tab or use injectWorkspaceNavigate()',
    readsLib: true,
  },
]

/** `file:line: text` for each match outside the reader's own file, and a line for a second file of that name. */
export function oneReaderFindings(reader: OneReader, files: readonly { rel: string; text: string }[]): string[] {
  const out: string[] = []
  const owners = files.filter((file) => file.rel.startsWith('web/src/') && file.rel.split('/').pop() === reader.allowedName)
  if (owners.length > 1) out.push(`${owners.length} files are named ${reader.allowedName}: ${owners.map((f) => f.rel).join(', ')}; there is one`)
  for (const file of files) {
    if (owners.includes(file)) continue
    stripComments(file.text)
      .split('\n')
      .forEach((line, i) => {
        if (reader.patterns.some((pattern) => pattern.test(line))) out.push(`${file.rel}:${i + 1}: ${line.trim()}`)
      })
  }
  return out
}
