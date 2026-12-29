/**
 * The shared walker for grep-tests (`__tests__/helpers/source-tree.ts`): what
 * it lists, what it drops, how it strips comments and how it compares a count
 * with a baseline. It also carries the grep-test that keeps the walker single:
 * no other test walks a directory and reads source under the repository's code
 * folders on its own.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  REPO_ROOT,
  compareWithBaseline,
  listSourceFiles,
  readSourceFiles,
  stripComments,
  stripCssComments,
} from '../../helpers/source-tree'

const PROBE_DIR = path.join(REPO_ROOT, '__tests__', 'unit', 'helpers', '__source-tree-probe__')
const PROBE_REL = '__tests__/unit/helpers/__source-tree-probe__'
/** `coverage/` is in `.gitignore`; the probe there must never be listed. */
const IGNORED_DIR = path.join(REPO_ROOT, 'coverage', '__source-tree-probe__')

beforeAll(() => {
  // The listing is memoized per Jest worker, so the probes exist before the first call.
  fs.mkdirSync(PROBE_DIR, { recursive: true })
  fs.writeFileSync(path.join(PROBE_DIR, 'untracked-probe.ts'), 'export const probe = 1\n')
  fs.writeFileSync(path.join(PROBE_DIR, 'untracked-probe.css'), '.probe {}\n')
  fs.writeFileSync(path.join(PROBE_DIR, 'untracked-probe.test.ts'), 'export {}\n')
  fs.writeFileSync(path.join(PROBE_DIR, 'untracked-probe.d.ts'), 'export {}\n')
  fs.mkdirSync(IGNORED_DIR, { recursive: true })
  fs.writeFileSync(path.join(IGNORED_DIR, 'ignored-probe.ts'), 'export const ignored = 1\n')
})

afterAll(() => {
  fs.rmSync(PROBE_DIR, { recursive: true, force: true })
  fs.rmSync(IGNORED_DIR, { recursive: true, force: true })
})

describe('listSourceFiles', () => {
  it('lists repo-relative paths with / separators, sorted', () => {
    const files = listSourceFiles({ roots: ['lib/navigation'] })
    expect(files.length).toBeGreaterThan(0)
    expect(files).toEqual([...files].sort())
    for (const file of files) {
      expect(file.startsWith('lib/navigation/')).toBe(true)
      expect(file).not.toContain('\\')
    }
  })

  it('takes a directory or a single file as a root, and only that root', () => {
    expect(listSourceFiles({ roots: ['lib/navigation/registry.ts'] })).toEqual(['lib/navigation/registry.ts'])
    const files = listSourceFiles({ roots: ['lib/nav'] })
    expect(files).toEqual([])
  })

  it('keeps .ts and .tsx unless extensions say otherwise', () => {
    const base = { roots: [PROBE_REL], includeTests: true }
    expect(listSourceFiles(base)).toEqual([
      `${PROBE_REL}/untracked-probe.d.ts`,
      `${PROBE_REL}/untracked-probe.test.ts`,
      `${PROBE_REL}/untracked-probe.ts`,
    ])
    expect(listSourceFiles({ ...base, extensions: ['.css'] })).toEqual([`${PROBE_REL}/untracked-probe.css`])
  })

  it('drops tests and mocks unless includeTests is set', () => {
    const withTests = listSourceFiles({ roots: ['lib/navigation', '__tests__/unit/lib/navigation'], includeTests: true })
    const without = listSourceFiles({ roots: ['lib/navigation', '__tests__/unit/lib/navigation'] })
    expect(withTests.some((f) => f.startsWith('__tests__/'))).toBe(true)
    expect(without.some((f) => f.startsWith('__tests__/'))).toBe(false)
    expect(without.every((f) => !/\.(test|spec)\./.test(f))).toBe(true)
    expect(listSourceFiles({ roots: ['__mocks__'] })).toEqual([])
    expect(listSourceFiles({ roots: ['__mocks__'], includeTests: true }).length).toBeGreaterThan(0)
  })

  it('drops an excluded prefix or pattern', () => {
    const all = listSourceFiles({ roots: ['lib/navigation'] })
    expect(all).toContain('lib/navigation/registry.ts')
    expect(listSourceFiles({ roots: ['lib/navigation'], exclude: ['lib/navigation/registry.ts'] })).not.toContain(
      'lib/navigation/registry.ts',
    )
    expect(listSourceFiles({ roots: ['lib/navigation'], exclude: ['lib/navigation'] })).toEqual([])
    expect(listSourceFiles({ roots: ['lib/navigation'], exclude: [/registry/] })).not.toContain(
      'lib/navigation/registry.ts',
    )
    // A prefix names whole path segments: `lib/navigation/reg` is not `lib/navigation/registry.ts`.
    expect(listSourceFiles({ roots: ['lib/navigation'], exclude: ['lib/navigation/reg'] })).toContain(
      'lib/navigation/registry.ts',
    )
  })

  it('follows .gitignore: build output and ignored folders never appear', () => {
    const files = listSourceFiles({ roots: ['coverage', 'node_modules', 'dist'] })
    expect(files).toEqual([])
    expect(listSourceFiles({ roots: ['coverage/__source-tree-probe__'] })).toEqual([])
  })

  it('sees a new file that is not yet tracked', () => {
    expect(listSourceFiles({ roots: [PROBE_REL], includeTests: true })).toContain(`${PROBE_REL}/untracked-probe.ts`)
  })
})

describe('readSourceFiles', () => {
  it('returns the text and both paths', () => {
    const [file] = readSourceFiles({ roots: [PROBE_REL], includeTests: true, exclude: [/\.d\.ts$/, /\.test\./] })
    expect(file.rel).toBe(`${PROBE_REL}/untracked-probe.ts`)
    expect(file.abs).toBe(path.join(REPO_ROOT, file.rel))
    expect(file.text).toBe('export const probe = 1\n')
  })
})

describe('stripComments', () => {
  it('blanks line and block comments and keeps the line count', () => {
    const source = ['const a = 1 // note', '/* one', ' two */ const b = 2', '// all', 'const c = 3'].join('\n')
    const stripped = stripComments(source)
    expect(stripped.split('\n')).toHaveLength(5)
    expect(stripped.length).toBe(source.length)
    expect(stripped).not.toMatch(/note|one|two|all/)
    expect(stripped).toContain('const a = 1')
    expect(stripped).toContain('const b = 2')
    expect(stripped).toContain('const c = 3')
  })

  it('keeps comment markers inside strings, templates and regular expressions', () => {
    const source = [
      "const url = 'http://x'",
      'const other = "a // b /* c */"',
      'const t = `page ${a} // still text ${b}`',
      'const re = /\\/\\/ not a comment/',
      "const q = /['\"]/ // trailing",
    ].join('\n')
    const stripped = stripComments(source)
    expect(stripped).toContain("'http://x'")
    expect(stripped).toContain('"a // b /* c */"')
    expect(stripped).toContain('// still text')
    expect(stripped).toContain('/\\/\\/ not a comment/')
    expect(stripped).toContain("/['\"]/")
    expect(stripped).not.toContain('trailing')
  })

  it('treats a division as a division', () => {
    const stripped = stripComments('const half = total / 2 // half\nconst r = a / b / c')
    expect(stripped).toContain('total / 2')
    expect(stripped).toContain('a / b / c')
    expect(stripped).not.toContain('half\n')
  })

  it('takes a slash after a keyword for a regular expression, not a division', () => {
    const source = "const f = (s) => { return /^https?:\\/\\//.test(s) && removeAll(s) } // gone\nconst myreturn = total / 2 // gone"
    const stripped = stripComments(source)
    expect(stripped).toContain('removeAll(s) }')
    expect(stripped).toContain('total / 2')
    expect(stripped).not.toContain('gone')
  })

  it.each([
    ['an address', String.raw`if (x) /https?:\/\//.test(y); code()`],
    ['a marker in a character class', 'if (x) /[/*]/.test(y); code()'],
    ['a condition with parentheses of its own', String.raw`while (f(x) && (y)) /\/\//.test(z) && code()`],
    ['a loop that waits', String.raw`for await (const x of xs) /\/\//.test(x) && code()`],
  ])('takes a slash after the condition of a statement for a regular expression: %s', (_what, source) => {
    expect(stripComments(`${source} // gone`)).toBe(`${source}        `)
  })

  it.each([
    ['a sum', '(a + b) / c '],
    ['a call', 'f(x) / 2 '],
    ['a call inside a condition', 'if (f(x) / 2 > 1) code() '],
    ['a method named like a keyword', 'list.for(x) / 2 '],
    ['a name that ends like a keyword', 'notif(x) / 2 '],
  ])('takes a slash after any other parenthesis for a division: %s', (_what, source) => {
    expect(stripComments(`${source}// note`)).toBe(`${source}       `)
  })

  it('strips a comment inside a template expression', () => {
    expect(stripComments('const t = `x ${/* hidden */ y} z`')).not.toContain('hidden')
  })
})

describe('stripCssComments', () => {
  it('blanks comments and keeps the length and the line breaks', () => {
    const source = '/* one\n two */ .a { color: red; /* three */ }\n.b { top: 0 }\n/* never closed'
    const stripped = stripCssComments(source)
    expect(stripped).toHaveLength(source.length)
    expect(stripped.split('\n')).toHaveLength(4)
    expect(stripped).not.toMatch(/one|two|three|never/)
    expect(stripped).toContain('.a { color: red;')
    expect(stripped).toContain('.b { top: 0 }')
  })

  it.each([
    ['a double-quoted string', '.a::after { content: "/*" }'],
    ['a single-quoted string with an escaped quote', ".a::after { content: 'it\\'s /*' }"],
    ['an address with no quotes', '.a { background: url(img/*.png) }'],
  ])('does not take the marker in %s for a comment', (_what, rule) => {
    const stripped = stripCssComments(`${rule}\n.hidden { display: none } /* gone */`)
    expect(stripped).toContain(rule)
    expect(stripped).toContain('.hidden { display: none }')
    expect(stripped).not.toContain('gone')
  })

  it('keeps nothing of a quote inside a comment', () => {
    expect(stripCssComments("/* it's */ .a { top: 0 } /* isn't */").trim()).toBe('.a { top: 0 }')
  })

  it('answers empty for empty', () => {
    expect(stripCssComments('')).toBe('')
  })
})

describe('compareWithBaseline', () => {
  it('reports each of the four lists', () => {
    const result = compareWithBaseline(
      { 'a.ts': 1, 'b.ts': 3, 'c.ts': 1, 'd.ts': 0 },
      { 'b.ts': 2, 'c.ts': 2, 'e.ts': 1 },
    )
    expect(result).toEqual({ added: ['a.ts'], grown: ['b.ts'], shrunk: ['c.ts'], gone: ['e.ts'] })
  })

  it('is empty when the tree equals the baseline', () => {
    expect(compareWithBaseline({ 'a.ts': 2 }, { 'a.ts': 2 })).toEqual({
      added: [],
      grown: [],
      shrunk: [],
      gone: [],
    })
  })
})

/**
 * One walker. A grep-test lists its files through `source-tree.ts`; a test that
 * walks a directory with `readdirSync` and also reads source under a code
 * folder has grown a second walker. Tests that walk a temporary directory they
 * built themselves, or a directory that is not source, are the allowlist.
 */
describe('one walker for the grep-tests', () => {
  const CODE_FOLDER = /['"`](?:\.\/)?(?:lib|app|components|hooks|migrations|packages|plugins)(?:\/|['"`])/
  const WALKS = /\b(?:readdirSync|readdir|opendirSync|globSync)\b|fs\.promises\.readdir|\bglob\s*\(/

  /** Tests that walk a directory that is not source, and read a code folder separately. */
  const ALLOWED = new Set<string>([
    // Lists its files through source-tree.ts; the walks are in its planted samples.
    '__tests__/unit/architecture/gate-hygiene.test.ts',
    // A lock file's temporary directory.
    '__tests__/unit/lib/database/instance-lock-file-states.test.ts',
    // Loads each built plugin's `index.js` and `manifest.json`; it runs them, it does not grep them.
    '__tests__/unit/lib/llm/image-transport.test.ts',
    // The theme scaffolder's temporary output directory.
    '__tests__/unit/packages/quilltap-themes-create.test.ts',
    // Lists the built plugins and reads each `manifest.json` to find the chat providers; it runs them, it does not grep them.
    '__tests__/unit/plugins/chat-model-list-failure.test.ts',
    // Reads the plugin's prompt files (Markdown content), not source.
    '__tests__/unit/plugins/default-system-prompts-content.test.ts',
  ])

  it('no other test both walks a directory and reads source under a code folder', () => {
    const offenders = readSourceFiles({ roots: ['__tests__/unit'], includeTests: true })
      .filter(({ rel }) => rel !== '__tests__/unit/helpers/source-tree.test.ts' && !ALLOWED.has(rel))
      .filter(({ text }) => {
        const code = stripComments(text)
        return WALKS.test(code) && /\breadFileSync\b|\.promises\.readFile\b|\breadFile\s*\(/.test(code) && CODE_FOLDER.test(code)
      })
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })

  it('the fence catches what it is meant to', () => {
    const walker = "for (const e of fs.readdirSync(dir)) fs.readFileSync(path.join(ROOT, 'lib', e))"
    expect(WALKS.test(walker) && CODE_FOLDER.test(walker)).toBe(true)
    expect(CODE_FOLDER.test("path.join(root, 'library')")).toBe(false)
  })

  it('every allowlist entry still exists', () => {
    for (const rel of ALLOWED) expect(fs.existsSync(path.join(REPO_ROOT, rel))).toBe(true)
  })
})
