/**
 * The gate over the gates. A test that reads source is only as good as what it
 * can see of it.
 *
 * Rule 1: no test, and no script under `scripts/` or `web/scripts/` (the lint
 * gates are there), removes comments by itself. `stripComments` (code) and
 * `stripCssComments` (stylesheets) in `__tests__/helpers/source-tree.ts` are the
 * two ways. A private expression takes the `/*` in a string such as
 * `'Tools/*.tool.json'`, or in a line comment, for the start of a comment and
 * blanks the code after it up to the next real end of one. A filter that drops
 * lines by how they begin loses code that follows a comment on its line, and
 * keeps a comment that follows code.
 *
 * Rule 2: a test that reads source does it as a fence (`defineFence`,
 * `__tests__/helpers/fence.ts`), which cannot go without its planted cases and
 * its check for stale entries. What is no fence has another form and says so in
 * `OTHER_FORM`, or was there before the helper and is a debt, listed in
 * `architecture/gate-hygiene.json`. That list only shrinks: a new test is never
 * added to it.
 *
 * Rule 3: no test runs `git grep`. It searches text with its comments in.
 *
 * Rule 4: every entry of the lists still needs its place.
 *
 * Rule 5: a suite on a real instance takes its mocks from
 * `__tests__/helpers/real-instance-mocks.ts` and sets none of them itself. Jest
 * runs the suite's own mock first, so the shared one would replace it without a
 * word.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { readSourceFiles, REPO_ROOT, stripComments } from '../../helpers/source-tree'

const SELF = '__tests__/unit/architecture/gate-hygiene.test.ts'

/** Every test outside `web/`, and the shared helpers, once for all the rules. */
const FILES = readSourceFiles({
  roots: ['.'],
  extensions: ['.ts', '.tsx', '.js', '.mjs'],
  includeTests: true,
  exclude: ['web', '__tests__/helpers/source-tree.ts'],
}).filter(({ rel }) => isTest(rel) || rel.startsWith('__tests__/helpers/'))

/** The scripts, which rule 1 reads too: most lint gates are among them. */
const SCRIPTS = readSourceFiles({ roots: ['scripts', 'web/scripts'], extensions: ['.ts', '.mts', '.js', '.mjs', '.cjs'] })

function isTest(rel: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(rel)
}

// ─── Rule 1: one comment stripper ────────────────────────────────────────────

/** What a private stripper looks like, read in the test's own source with its comments removed. */
const PRIVATE_STRIPPER: readonly RegExp[] = [
  // An expression for a whole block comment: /\/\*[\s\S]*?\*\//
  /\\\/\\\*[^\n]{1,40}?\\\*\\\//,
  // A replace of a line comment to the end of its line: .replace(/\/\/.*$/gm, …)
  /\.replace(?:All)?\(\s*\/[^\n]{0,30}?\\\/\\\/(?:\.|\[\^\\n\])\*/,
  // A test of how a line begins: /^\s*(\*|\/\/|\/\*)/
  /\^\\s\*\((?:\?:)?[^)\n]*\\\/(?:\\\/|\\\*)[^)\n]*\)/,
  // The same with no group: /^\s*\/\//, /^\s*\/\*/ or /^\s*\/?\*/
  /\^\\s\*\\\/(?:\\\/|\??\\\*)/,
  // The same with startsWith: line.startsWith('//') or line.startsWith('/*')
  /\.startsWith\(\s*(['"`])\/[/*]\1/,
  // A cut at the two slashes: line.split('//')[0]
  /\.split\(\s*(['"`])\/\/\1/,
]

const stripsByItself = (text: string): boolean => {
  const code = stripComments(text)
  return PRIVATE_STRIPPER.some((pattern) => pattern.test(code))
}

/** Tests and scripts that match and may, and why. */
const STRIPPER_ALLOWED: Readonly<Record<string, string>> = {
  [SELF]: 'holds the samples below',
  'scripts/sync-wiki.ts': 'asks whether a link names another host, and strips nothing',
  'web/scripts/lib/e2e-selectors.ts': 'tells an XPath selector from a CSS one, and strips nothing',
}

describe('a test or a script removes comments through source-tree.ts', () => {
  const found = [...FILES, ...SCRIPTS].filter(({ text }) => stripsByItself(text)).map(({ rel }) => rel)

  it('reads the tests of the server, the packages and the shared helpers', () => {
    expect(FILES.length).toBeGreaterThan(2000)
    expect(FILES.map(({ rel }) => rel)).toEqual(expect.arrayContaining([
      SELF,
      '__tests__/helpers/web-source-gates.ts',
      'packages/quilltap/lib/__tests__/child-process-env.test.js',
    ]))
  })

  it('reads the scripts of the repository and of the Angular app', () => {
    expect(SCRIPTS.map(({ rel }) => rel)).toEqual(expect.arrayContaining(['scripts/check-css-vars.mjs', 'web/scripts/check-a11y-names.ts']))
  })

  it('no test and no script has a comment stripper of its own', () => {
    expect(found.filter((rel) => !(rel in STRIPPER_ALLOWED))).toEqual([])
  })

  it('every allowed file still needs its place', () => {
    expect(Object.keys(STRIPPER_ALLOWED).filter((rel) => !found.includes(rel))).toEqual([])
  })

  it.each([
    ['a block comment', String.raw`const code = text.replace(/\/\*[\s\S]*?\*\//g, '')`],
    ['a block comment, spelled another way', String.raw`const code = text.replace(/\/\*(?:.|\n)*?\*\//g, '')`],
    ['a line comment', String.raw`const code = text.replace(/(^|[^:])\/\/.*$/gm, '$1')`],
    ['a line comment, spelled another way', String.raw`const code = text.replace(/\/\/[^\n]*/g, '')`],
    ['a filter of lines', String.raw`lines.filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))`],
    ['a filter of lines by startsWith', `lines.filter((line) => !line.trim().startsWith('//'))`],
    ['a filter of lines, with no group', String.raw`lines.filter((l) => !/^\s*\/\//.test(l))`],
    ['a filter of the lines of a block comment, with no group', String.raw`lines.filter((l) => !/^\s*\/?\*/.test(l))`],
    ['a filter of the lines that open a block comment, with no group', String.raw`lines.filter((l) => !/^\s*\/\*/.test(l))`],
    ['a cut at the two slashes', `const code = line.split('//')[0]`],
    ['a cut at the two slashes, in other quotes', 'const [code] = line.split("//")'],
  ])('catches %s', (_what, source) => {
    expect(stripsByItself(source)).toBe(true)
  })

  it.each([
    ['the shared stripper', "const code = stripComments(text)"],
    ['an expression quoted in a comment', String.raw`// not .replace(/\/\*[\s\S]*?\*\//g, '')`],
    ['a glob in an expression', String.raw`expect(sh).toMatch(/rm -rf plugins\/dist\/\*\/node_modules/)`],
    ['an address', String.raw`url.replace(/^https?:\/\//, '')`],
    ['an address cut at its scheme', "const [scheme] = url.split('://')"],
    ['a line that begins with a path', String.raw`/^\s*\/api\/v1/.test(line)`],
    ['a path that starts at the root', "rel.startsWith('/')"],
  ])('passes %s', (_what, source) => {
    expect(stripsByItself(source)).toBe(false)
  })
})

// ─── Rule 2: a test that reads source is a fence ─────────────────────────────

/** The helpers that hand a test the source tree. `fence.ts` is not one: it is the way to be seen by none of this. */
const WALKER = /(?:^|\/)(?:source-tree|import-graph|web-gate|web-source-gates|layer-map|module-state)$/
/** A path into the source, from the root or from a test beside it. */
const SOURCE_PATH = /^(?:\.{1,2}\/)*((?:lib|server|migrations|packages)(?:\/.*)?)$/
const CODE_FILE = /\.[cm]?[jt]sx?$/

/** Whether an expression names a module or a mock of one, and not a file to read. */
function namesAModule(node: ts.Node): boolean {
  const { parent } = node
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent)) return true
  return ts.isCallExpression(parent) && parent.arguments[0] === node && /^(?:import|jest\..+|\w*[rR]equire(?:\..+)?)$/.test(parent.expression.getText())
}

/** Whether an import takes the repository's root from the walker, and no file. */
function takesOnlyTheRoot(node: ts.Node): boolean {
  if (!ts.isImportDeclaration(node)) return false
  const names = node.importClause?.namedBindings
  return names !== undefined && ts.isNamedImports(names) && names.elements.every((name) => (name.propertyName ?? name.name).text === 'REPO_ROOT')
}

/** A path as a test spells it. `anchored`: it is known from the root, and not only from an unknown folder on. */
interface Place {
  at: string
  /** Something the test does not spell goes after it. */
  open: boolean
  anchored: boolean
}

/** The initializer of the constant that `use` names, in the scope it is used in. */
function constantValue(use: ts.Identifier): ts.Expression | undefined {
  for (let scope: ts.Node = use.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((parameter) => parameter.name.getText() === use.text)) return undefined
    if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) continue
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue
      const held = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === use.text)
      // A name used within its own declaration is not looked up again.
      if (held) return use.pos >= held.pos && use.end <= held.end ? undefined : held.initializer
    }
  }
  return undefined
}

/** One part of a longer path, when all of it is known; else null. `test` is the path of the test. */
function knownPart(node: ts.Expression, test: string): Place | null {
  if (ts.isStringLiteralLike(node)) return { at: node.text, open: false, anchored: false }
  if (ts.isIdentifier(node)) {
    if (node.text === '__dirname') return { at: path.posix.dirname(test), open: false, anchored: true }
    const value = constantValue(node)
    return value === undefined ? null : knownPart(value, test)
  }
  const place = placeOf(node, test)
  return place === null || place.open ? null : place
}

/** The operands of `a + b + c`, and the text and the spans of a template, in their order. */
function addedParts(node: ts.Expression): ts.Expression[] | null {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [...(addedParts(node.left) ?? [node.left]), ...(addedParts(node.right) ?? [node.right])]
  }
  return null
}

/** The parts of a path that is joined, added up or a template: what is known of each, or null. `null` for another expression. */
function partsOf(node: ts.Expression, test: string): { parts: Array<Place | null>; joined: boolean } | null {
  if (ts.isCallExpression(node)) {
    if (!/(?:^|\.)(?:join|resolve)$/.test(node.expression.getText())) return null
    return { parts: node.arguments.map((part) => knownPart(part, test)), joined: true }
  }
  const text = (at: string): Place => ({ at, open: false, anchored: false })
  const spelled = (part: ts.Expression): Array<Place | null> =>
    ts.isTemplateExpression(part)
      ? [text(part.head.text), ...part.templateSpans.flatMap((span) => [knownPart(span.expression, test), text(span.literal.text)])]
      : [knownPart(part, test)]
  const added = ts.isTemplateExpression(node) ? [node] : addedParts(node)
  if (added === null) return null
  return { parts: added.flatMap(spelled).filter((part) => part === null || part.at !== ''), joined: false }
}

/** What an expression spells of a path, from the first part that is a place in the source, or from `__dirname`. */
function placeOf(node: ts.Expression, test: string): Place | null {
  const found = partsOf(node, test)
  if (found === null) return null
  const { parts, joined } = found
  /** From the part at `start` up to the first that is not known. */
  const from = (start: number, anchored: boolean): Place => {
    const end = parts.indexOf(null, start)
    const run = parts.slice(start, end === -1 ? undefined : end).map((part) => part!.at)
    const at = joined ? run.join('/') : run.join('')
    return { at: path.posix.normalize(start > 0 && !joined && !anchored ? at.replace(/^\//, '') : at), open: end !== -1, anchored }
  }
  const anchor = parts.findLastIndex((part) => part?.anchored)
  if (anchor !== -1) return from(anchor, true)
  // A first part of '/app' is no place in this tree.
  if (parts[0]?.at.startsWith('/')) return null
  const start = parts.findIndex((part, i) => {
    if (part === null) return false
    if (joined || i === 0) return SOURCE_PATH.test(part.at)
    // Added to a part that is not known, it goes on with a '/': `${ROOT}/lib`.
    return parts[i - 1] === null && part.at.startsWith('/') && SOURCE_PATH.test(part.at.slice(1))
  })
  return start === -1 ? null : { ...from(start, false), anchored: true }
}

/** The path in the source that an expression spells, as far as the test spells it; `null` when it spells none. */
function sourcePathOf(node: ts.Expression, test: string): { rel: string; open: boolean } | null {
  const place = ts.isStringLiteralLike(node) ? knownPart(node, test) : placeOf(node, test)
  const rel = place === null ? undefined : SOURCE_PATH.exec(place.at)?.[1]
  // What lies beside a test is the test's own: its samples, another test.
  return place === null || rel === undefined || /(?:^|\/)__tests__(?:\/|$)/.test(rel) ? null : { rel, open: place.open }
}

const isFolder = (abs: string): boolean => statSync(abs, { throwIfNoEntry: false })?.isDirectory() ?? false

/**
 * Whether a path a test spells is code it reads. A folder is, when something
 * goes after it or the test lists folders; a package's own folder with nothing
 * after it is where a test loads or runs the package from.
 */
function isRead({ rel, open }: { rel: string; open: boolean }, lists: boolean): boolean {
  const abs = path.join(REPO_ROOT, rel)
  return CODE_FILE.test(rel) ? existsSync(abs) : (open || (lists && !/^packages(?:\/[^/]+)?$/.test(rel))) && isFolder(abs)
}

/** How a test gets at the source: through a walker, or by reading a file of it. `null` when it does neither. */
function readsSource(rel: string, text: string): string | null {
  const readsFiles = /\breadFile(?:Sync)?\b/.test(text)
  const lists = /\breaddir(?:Sync)?\b/.test(text)
  if (!readsFiles && !/source-tree|import-graph|web-gate|web-source-gates|layer-map|module-state/.test(text)) return null
  let how: string | null = null
  const visit = (node: ts.Node): void => {
    if (how !== null) return
    if (ts.isStringLiteralLike(node) && WALKER.test(node.text) && namesAModule(node) && !takesOnlyTheRoot(node.parent)) {
      how = `uses ${node.text.split('/').pop()}`
      return
    }
    // What is loaded as a module runs; its text is not read.
    if (ts.isExpression(node) && namesAModule(node)) return
    const found = readsFiles && ts.isExpression(node) ? sourcePathOf(node, rel) : null
    if (found !== null && isRead(found, lists)) {
      how = `reads ${found.rel}`
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true))
  return how
}

/** Tests that read source and are no fence, for a reason that stays true. */
const OTHER_FORM: Readonly<Record<string, string>> = {
  // Graph tests: a rule over the imports of many files at once.
  '__tests__/unit/architecture/layering.test.ts': 'the import graph against the layer map',
  '__tests__/unit/architecture/repository-locator.test.ts': 'the import graph from every entry point',
  '__tests__/unit/cli/cli-core-purity.test.ts': 'the closure of the files the CLI bundles',
  '__tests__/unit/server/dev-job-child-source.test.ts': 'the import graph from the job child',
  '__tests__/unit/server/dev-restart.test.ts': 'the closure of the files that restart the development server',
  '__tests__/unit/web-gates/source-gates.test.ts': 'the import graph of the Angular app, and pairs of files',
  // Tests over live objects: the source is compared with what the running code has.
  '__tests__/unit/helpers/fake-repositories.test.ts': 'compares the live container with the classes in the source',
  '__tests__/unit/lib/repositories/method-classification-guard.test.ts': 'classifies every method of the live container',
  '__tests__/unit/architecture/reapply-standard.test.ts': 'two fences, and the live settings a re-apply stops for against those a save reads',
  // Registry tests: a list the code ships and the files it names must be the same.
  '__tests__/unit/lib/api/contract/registry-completeness.test.ts': 'the API registry against the route files',
  '__tests__/unit/lib/api/contract/query-params.test.ts': 'each registry route against the parameters its files read',
  '__tests__/unit/lib/api/contract/responses.test.ts': 'the registry of response types against their files',
  '__tests__/unit/lib/keyboard/shortcuts-registry.test.ts': 'the shortcut registry against the calls that bind it',
  '__tests__/unit/lib/startup/phase-table.test.ts': 'the start-up table, its order and the call in each phase',
  '__tests__/unit/lib/llm/chat-background-model-documented.test.ts': 'the chat actions that ask the resolver against the section of API.md that names them',
  '__tests__/unit/architecture/closed-file-text.test.ts': 'every built-in tool beside the sources that name its files, with its fences',
  '__tests__/unit/architecture/module-state.test.ts': 'the inventory of module state, with a reason for each item in its own file',
  // Rules over the tests themselves, and over the helpers.
  [SELF]: 'reads the tests, and holds planted ones',
  '__tests__/unit/architecture/repository-mocks.test.ts': 'reads the tests, and compares their stubs with the live container',
  '__tests__/unit/helpers/source-tree.test.ts': 'tests the walker and the stripper themselves',
  '__tests__/unit/helpers/tests-exercise-source-guard.test.ts': 'reads the tests and not the source',
  '__tests__/unit/web-gates/a11y-shell-role.test.ts': 'runs a lint gate on files it plants',
  '__tests__/unit/web-gates/e2e-selectors.test.ts': 'runs a lint gate on files it plants',
  '__tests__/unit/web-gates/markup-gates.test.ts': 'runs the lint gates on files it plants',
  // What one match in one file cannot say. The rest of these tests are fences.
  '__tests__/unit/lib/utils/utility-chokepoints.test.ts': 'two files that give their state one name',
  '__tests__/unit/cli/cli-sql.test.ts': 'a rule over the comments, which a fence blanks',
  '__tests__/unit/lib/chat/name-roster-chokepoint.test.ts': 'five named scans each ask the roster',
  '__tests__/unit/lib/api/path-taken-answered.test.ts': 'a fence, whose pattern is the calls of the whole tree followed back',
  'packages/quilltap/lib/__tests__/cli-chokepoints.test.js': 'fences, and a rule over the CLI tests themselves',
  // The path is of a file that runs. What the test reads is what that wrote.
  '__tests__/unit/config/child-bundle-import-meta.test.ts': "reads the built bundle and the server's list of packages",
  '__tests__/unit/lib/cli-core/plugin-kit-inline-sdk.test.ts': 'builds a plugin and reads its bundle',
  '__tests__/unit/lib/database/instance-lock-file-states.test.ts': "runs the CLI's lock code and reads the lock file",
  '__tests__/unit/lib/database/suspend-keeps-instance-lock.test.ts': "runs the CLI's lock code and reads the lock file",
  '__tests__/unit/lib/startup/dbkey-mismatch-exit-log.test.ts': 'runs the key check in a process and reads its log',
  '__tests__/unit/packages/quilltap-themes-create.test.ts': 'runs the CLI and reads the theme it makes',
  '__tests__/unit/packages/quilltap/lock-helpers.test.js': "runs the CLI's lock code and reads the lock file",
  '__tests__/integration/packages/quilltap/restore-key-corrupt.integration.test.js': 'runs the CLI and reads the key files it leaves',
  'packages/quilltap/lib/__tests__/mcp-server.test.js': 'runs the CLI on an empty instance and reads what it prints',
  'packages/quilltap/lib/__tests__/plugin-commands.test.js': 'runs the CLI and reads the plugin it makes',
}

const DEBTS = (
  JSON.parse(readFileSync(path.join(REPO_ROOT, 'architecture', 'gate-hygiene.json'), 'utf8')) as { debts: string[] }
).debts

describe('a test that reads source is a fence', () => {
  const found = new Map<string, string>()
  for (const { rel, text } of FILES) {
    const how = isTest(rel) ? readsSource(rel, text) : null
    if (how !== null) found.set(rel, how)
  }

  it('no new test reads source by itself', () => {
    const fresh = [...found].filter(([rel]) => !(rel in OTHER_FORM) && !DEBTS.includes(rel)).map(([rel, how]) => `${rel}: ${how}`)
    if (fresh.length > 0) {
      throw new Error(
        `These tests read source and are no fence. Write them with defineFence (__tests__/helpers/fence.ts; "Grep-tests" in ` +
          `docs/developer/TESTING_GUIDE.md), or give the reason for another form in OTHER_FORM here.\n  ${fresh.join('\n  ')}`,
      )
    }
  })

  it('every debt and every other form still needs its place', () => {
    const stale = [...DEBTS, ...Object.keys(OTHER_FORM)].filter((rel) => !found.has(rel))
    if (stale.length > 0) {
      throw new Error(`These no longer read source by themselves: take them off the list.\n  ${stale.join('\n  ')}`)
    }
  })

  it('no test is on both lists, and none twice', () => {
    expect(DEBTS.filter((rel) => rel in OTHER_FORM)).toEqual([])
    expect(DEBTS).toEqual([...new Set(DEBTS)].sort())
  })

  it('every other form has a reason', () => {
    expect(Object.entries(OTHER_FORM).filter(([, reason]) => reason.split(/\s+/).length < 3)).toEqual([])
  })

  it.each([
    ['a shared walker', "import { readSourceFiles } from '../../helpers/source-tree'"],
    ['a shared walker, required', "const { stripComments } = require('../../../../__tests__/helpers/source-tree')"],
    ['the import graph', "import { buildImportGraph } from '../../helpers/import-graph'"],
    ['a file by its path', "const text = readFileSync(path.join(ROOT, 'lib/error-utils.ts'), 'utf8')"],
    ['a file by its parts', "const text = fs.readFileSync(path.join(process.cwd(), 'server', 'main.ts'), 'utf8')"],
    ['a file from beside it', "const text = await readFile(resolve(__dirname, '../../lib/error-utils.ts'), 'utf8')"],
    ['a file through a helper', "const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')\nread('server/main.ts')"],
    ['files with their names put in', "for (const name of NAMES) readFileSync(path.join(ROOT, 'lib', name), 'utf8')"],
    ['files of a folder', "for (const name of readdirSync('lib/utils')) readFileSync(name, 'utf8')"],
    ['a path with a name put in', "readFileSync(`lib/utils/${name}.ts`, 'utf8')"],
    ['a path after the root in a template', "readFileSync(`${ROOT}/lib/error-utils.ts`, 'utf8')"],
    ['a folder after the root in a template', "readFileSync(`${ROOT}/lib/${name}.ts`, 'utf8')"],
    ['a path added to the root', "readFileSync(ROOT + '/lib/error-utils.ts', 'utf8')"],
    ['a folder and a name added to the root', "readFileSync(ROOT + '/lib/' + name, 'utf8')"],
    ['a folder and a name added to it', "readFileSync('lib/' + name, 'utf8')"],
    ['a folder held in a constant and joined', "const LIB = path.join(ROOT, 'lib')\nreadFileSync(path.join(LIB, name), 'utf8')"],
    ['a folder held in a constant and resolved', "const LIB = path.resolve(ROOT, 'lib')\nit('x', () => { readFileSync(resolve(LIB, name), 'utf8') })"],
    ['a folder held in a constant and put in a template', "const LIB = path.join(ROOT, 'lib')\nreadFileSync(`${LIB}/${name}`, 'utf8')"],
    ['a folder held in a constant and added to', "const LIB = path.join(ROOT, 'lib')\nreadFileSync(LIB + '/error-utils.ts', 'utf8')"],
    ['a package held in a constant', "const CLI = path.join(ROOT, 'packages/quilltap')\nreadFileSync(path.join(CLI, 'bin', 'quilltap.js'), 'utf8')"],
    ['a folder joined inside a join', "readFileSync(path.join(path.join(ROOT, 'lib'), name), 'utf8')"],
  ])('sees %s', (_what, source) => {
    expect(readsSource('planted.test.ts', source)).not.toBeNull()
  })

  it.each([
    ['a file by its parts', "readFileSync(path.join(__dirname, '..', 'child-entry.ts'), 'utf8')"],
    ['a file by one part', "readFileSync(resolve(__dirname, '../child-entry.ts'), 'utf8')"],
    ['a file in a template', "readFileSync(`${__dirname}/../child-entry.ts`, 'utf8')"],
    ['files with their names put in', "readFileSync(path.join(__dirname, '..', name), 'utf8')"],
    ['a file of a folder held in a constant', "const CHILD = path.join(__dirname, '..')\nreadFileSync(path.join(CHILD, 'child-entry.ts'), 'utf8')"],
  ])('sees, in a test beside the source, %s', (_what, source) => {
    expect(readsSource('lib/background-jobs/child/__tests__/planted.test.ts', source)).toMatch(/^reads lib\/background-jobs\/child/)
  })

  it.each([
    ['a fence', "import { defineFence } from '../../helpers/fence'\ndefineFence({ roots: ['lib'] })"],
    ['the root alone', "import { REPO_ROOT } from '../../helpers/source-tree'"],
    ['a module it imports', "import { x } from '../../lib/error-utils'\njest.mock('../../lib/error-utils')\nreadFileSync(tmp)"],
    ['a module it loads by its path', "const lock = require(path.join(__dirname, '../../lib/error-utils.ts'))\nreadFileSync(tmp)"],
    ['a file it made', "readFileSync(path.join(tmp, 'data', 'x.json'), 'utf8')"],
    ['a file of another tree', "readFileSync(path.join('/app', 'server', 'main.ts'), 'utf8')"],
    ['a file of another tree, in a template', "readFileSync(`/app/${name}/lib/error-utils.ts`, 'utf8')"],
    ['a file of another tree, added up', "readFileSync('/app' + '/lib/error-utils.ts', 'utf8')"],
    ['a file it made in a folder with the name of a constant elsewhere', "it('a', () => { const dir = path.join(ROOT, 'lib') })\nit('b', () => { const dir = tmp(); readFileSync(path.join(dir, name), 'utf8') })"],
    ['a file of a package that is not code', "const CLI = path.join(ROOT, 'packages/quilltap')\nreadFileSync(path.join(CLI, 'package.json'), 'utf8')"],
    ['a file that is not code', "readFileSync(path.join(ROOT, 'packages/quilltap/package.json'), 'utf8')"],
    ['a path it reads nothing at', "expect(layerOf('lib/error-utils.ts')).toBe('foundation')"],
  ])('leaves %s alone', (_what, source) => {
    expect(readsSource('planted.test.ts', source)).toBeNull()
  })

  it.each([
    ['a sample beside it', "readFileSync(path.join(__dirname, 'samples', name), 'utf8')"],
    ['a folder of its own with the name of a source folder', "readFileSync(path.join(__dirname, 'lib', 'error-utils.ts'), 'utf8')"],
    ['a module beside it that it loads', "const entry = require(path.join(__dirname, '..', 'child-entry.ts'))\nreadFileSync(tmp)"],
  ])('leaves alone, in a test beside the source, %s', (_what, source) => {
    expect(readsSource('lib/background-jobs/child/__tests__/planted.test.ts', source)).toBeNull()
  })
})

// ─── Rule 3: no git grep ─────────────────────────────────────────────────────

const GIT_GREP: readonly RegExp[] = [
  // execFileSync('git', ['grep', …]), whatever stands between the two
  /(['"`])git\1\s*,[^;]{0,80}?(['"`])grep\2/,
  // execSync('git grep …')
  /(['"`])git\s+(?:-\S+\s+(?:\S+\s+)?)*grep\b/,
]

const runsGitGrep = (text: string): boolean => {
  const code = stripComments(text)
  return GIT_GREP.some((pattern) => pattern.test(code))
}

describe('no test runs git grep', () => {
  it('none does', () => {
    expect(FILES.filter(({ rel, text }) => rel !== SELF && runsGitGrep(text)).map(({ rel }) => rel)).toEqual([])
  })

  it.each([
    ['its arguments in a list', "execFileSync('git', ['grep', '-lE', pattern, '--', ...dirs], { cwd: ROOT })"],
    ['a list over two lines', "spawnSync(\n  'git',\n  ['-C', ROOT, 'grep', '-n', pattern],\n)"],
    ['a command line', "execSync('git grep -n pattern')"],
    ['a command line with an option first', 'execSync(`git -C ${ROOT} grep -n pattern`)'],
  ])('catches %s', (_what, source) => {
    expect(runsGitGrep(source)).toBe(true)
  })

  it.each([
    ['another command of git', "execFileSync('git', ['ls-files', '-z'])"],
    ['a mention in a comment', "// 'git grep' searched text with its comments in\nconst grep = 1"],
    ["the CLI's own grep", "run(['docs', 'grep', 'harbor'])"],
  ])('passes %s', (_what, source) => {
    expect(runsGitGrep(source)).toBe(false)
  })
})

// ─── Rule 5: one block of mocks for a real instance ──────────────────────────

const INSTANCE_MOCKS = '__tests__/helpers/real-instance-mocks.ts'

/** The modules a file mocks or unmocks, by the names it gives them. */
const mockedBy = (text: string): string[] =>
  [...stripComments(text).matchAll(/\bjest\s*\.\s*(?:mock|unmock|doMock|dontMock)\s*(?:<[^;]{0,200}?>\s*)?\(\s*(['"`])([^'"`]+)\1/g)].map((match) => match[2])

const SHARED_MOCKS = new Set(mockedBy(FILES.find(({ rel }) => rel === INSTANCE_MOCKS)?.text ?? ''))

/** What is wrong with how a suite on a real instance gets its mocks; `null` when nothing is, or when it uses none. */
function instanceMocksFault(text: string): string | null {
  const code = stripComments(text)
  const loads = (name: string) => new RegExp(String.raw`(?:\bfrom|\bimport\s*\(?|\brequire(?:Actual)?\s*(?:<[^;]{0,200}?>\s*)?\()\s*(['"])[^'"]*\/${name}\1`).test(code)
  const takesShared = loads('real-instance-mocks')
  if (!takesShared) return loads('real-instance') ? `does not import ${INSTANCE_MOCKS}` : null
  const own = mockedBy(text).filter((name) => SHARED_MOCKS.has(name))
  return own.length > 0 ? `mocks ${own.join(', ')} itself, and ${INSTANCE_MOCKS} replaces that` : null
}

/** Suites that need another stand-in for one of the shared modules, and which. */
const OWN_INSTANCE_MOCKS: Readonly<Record<string, string>> = {
  '__tests__/integration/lib/background-jobs/host-call-needs-the-claim.integration.test.ts': "a logger that takes the job child's transport",
  '__tests__/integration/lib/background-jobs/always-writes.integration.test.ts': "a logger that takes the job child's transport",
  '__tests__/integration/lib/memory/cursor-follows-its-message.integration.test.ts': "a factory that answers the job child's proxy inside a job",
  '__tests__/integration/lib/memory/fold-cursor-commits.integration.test.ts': "a factory that answers the job child's proxy inside a job",
  '__tests__/integration/lib/memory/scene-close-cursor.integration.test.ts': "a factory that answers the job child's proxy inside a job",
  '__tests__/unit/helpers/fake-repositories.test.ts': 'a manager and a factory that are real only while the instance is up',
}

describe('a suite on a real instance takes the shared mocks', () => {
  const found = FILES.filter(({ rel }) => isTest(rel) && rel !== SELF)
    .map(({ rel, text }) => ({ rel, fault: instanceMocksFault(text) }))
    .filter(({ fault }) => fault !== null)

  it('reads the shared block', () => {
    expect([...SHARED_MOCKS]).toEqual(expect.arrayContaining(['better-sqlite3', '@/lib/database/manager', '@/lib/logger']))
  })

  it('every suite does, or says what it needs instead', () => {
    expect(found.filter(({ rel }) => !(rel in OWN_INSTANCE_MOCKS)).map(({ rel, fault }) => `${rel}: ${fault}`)).toEqual([])
  })

  it('every suite with its own still needs it', () => {
    expect(Object.keys(OWN_INSTANCE_MOCKS).filter((rel) => !found.some((suite) => suite.rel === rel))).toEqual([])
  })

  it.each([
    ['a suite without the shared block', "import { startRealInstance } from '../../helpers/real-instance'"],
    ['the same, by a dynamic import', "const { startRealInstance } = await import('../../helpers/real-instance')"],
    ['the same, by require', "const { startRealInstance } = require('../../helpers/real-instance')"],
    ['the same, by requireActual', "const { startRealInstance } = jest.requireActual('../../helpers/real-instance')"],
    ['the same, by a typed requireActual', "const real = jest.requireActual<RealInstanceModule>('../../helpers/real-instance')"],
    ['a mock beside the shared block, loaded by a dynamic import', "jest.mock('@/lib/logger', mine)\nawait import('../../helpers/real-instance-mocks')"],
    ['a mock the shared block replaces', "jest.mock('@/lib/logger', () => ({ logger: mine }))\nimport '../../helpers/real-instance-mocks'"],
    ['a typed one', "jest.mock<typeof import('@/lib/logger')>('@/lib/logger', mine)\nimport '../../helpers/real-instance-mocks'"],
  ])('catches %s', (_what, source) => {
    expect(instanceMocksFault(source)).not.toBeNull()
  })

  it.each([
    ['the shared block', "import '../../helpers/real-instance-mocks'\nimport { startRealInstance } from '../../helpers/real-instance'"],
    ['a mock of another module beside it', "jest.mock('@/lib/mount-index/watcher', mine)\nimport '../../helpers/real-instance-mocks'"],
    ['a suite with no instance', "jest.mock('@/lib/logger', () => ({ logger: mine }))"],
  ])('passes %s', (_what, source) => {
    expect(instanceMocksFault(source)).toBeNull()
  })
})
