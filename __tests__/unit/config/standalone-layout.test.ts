/**
 * The server reads some of its files relative to the working directory, which
 * in a packaged Quilltap is the root of the shipped tree. A file it reads that
 * the tree does not hold is missing only there: `help/` and `docs/` dropped
 * out of the tarball that way when Next stopped tracing the API routes, and a
 * production start logged "Help directory not found" while development worked.
 *
 * A reader can spell its path in many ways (`join`, `resolve`, a template, a
 * root kept in a variable), so this does not look for paths. It counts every
 * use of the working directory in the server's code and holds each file to an
 * entry below, which names what is read through it. Each path named is in the
 * shipped tree (APP_FILES in scripts/lib/standalone-tree.mjs, or what the
 * builds put there), or the entry says why it need not be. A new use fails
 * until somebody has answered the question: does the tree hold it?
 */

import { spawnSync } from 'child_process'
import path from 'path'
import { pathToFileURL } from 'url'

import { REPO_ROOT, readSourceFiles, stripComments } from '../../helpers/source-tree'

const ROOTS = ['lib', 'server', 'first-startup', 'migrations', 'app', 'components', 'hooks']

/** In the tree without being in APP_FILES: the builds put them there. */
const FROM_THE_BUILDS = ['package.json', '.next', 'dist/server', 'node_modules']

interface Reader {
  /** How many times the file's code names the working directory. */
  uses: number
  /** What it reads through it, all of which the shipped tree holds. */
  reads?: string[]
  /** What it reads that the tree does not hold, and why that is right. */
  notShipped?: string
}

const READERS: Record<string, Reader> = {
  'first-startup/index.ts': {
    uses: 3,
    reads: ['first-startup/imports', 'first-startup/avatars'],
    notShipped: 'first-startup/characters: optional JSON seed characters; the sample characters come from imports/',
  },
  'lib/background-jobs/host/processor-host.ts': {
    uses: 1,
    reads: ['dist/server/child-entry.mjs'],
    notShipped: 'lib/background-jobs/child/child-entry.ts: the job child in development only',
  },
  'lib/cli-core/plugins/load-module.ts': { uses: 4, reads: ['plugins/dist', 'plugins/dist/_sdk', 'node_modules'] },
  'lib/help/help-doc-sync.ts': { uses: 2, reads: ['help'] },
  'lib/paths.ts': { uses: 1, reads: ['themes/bundled'] },
  // The folder itself, so that no answer names a path under it; nothing in it is read.
  'lib/paths/disk-roots.ts': { uses: 1, reads: [] },
  'lib/plugins/installer.ts': { uses: 1, reads: ['plugins/dist'] },
  'lib/startup/version-guard.ts': { uses: 1, reads: ['package.json'] },
  'lib/terminal/shell-init.ts': {
    uses: 1,
    notShipped: "packages/quilltap/bin: the checkout's CLI, offered as an alias in a terminal; absent, no alias is made",
  },
  'lib/tools/handlers/self-inventory/builders.ts': { uses: 2, reads: ['docs/releases', 'docs/CHANGELOG.md'] },
  'lib/utils/node-require.ts': { uses: 1, reads: ['node_modules', 'package.json'] },
  'lib/validation/qtap-schema-validator.ts': { uses: 1, reads: ['public/schemas/qtap-export.schema.json'] },
  'migrations/scripts/migrate-site-plugins-to-data-dir.ts': {
    uses: 1,
    notShipped: 'folders of plugins an old instance kept beside the app, moved when they are there',
  },
  'migrations/scripts/migrate-user-plugins-to-site.ts': {
    uses: 1,
    notShipped: 'folders of plugins an old instance kept beside the app, moved when they are there',
  },
  'migrations/state.ts': { uses: 1, reads: ['package.json'] },
  'server/http/static.ts': {
    uses: 1,
    notShipped:
      'web and dist/web: the Angular build, read only when QUILLTAP_UI=angular; the tree holds it from the cutover (v5-0-cutover.md §5.4, C4), and until then that start stops with a message',
  },
  'server/load-env.ts': { uses: 1, notShipped: "the operator's own .env files, if any; the tree must hold none" },
  'server/main.ts': { uses: 1, reads: ['.next/required-server-files.json'] },
}

/** Development only: never in a packaged start. */
const DEVELOPMENT_ONLY = ['server/dev.mts', 'server/dev-supervisor.ts']

/** Every way code gets at the working directory itself. */
const WORKING_DIRECTORY = [
  /\bprocess\s*\??\.\s*cwd\b/g,
  /\bprocess\s*(?:\?\.)?\[\s*['"`]cwd['"`]\s*\]/g,
  /\{[^{}]*\bcwd\b[^{}]*\}\s*=\s*process\b(?!\s*\.)/g,
  /\bimport\b[^;'"]*\bcwd\b[^;'"]*\bfrom\s*['"](?:node:)?process['"]/g,
  /\bprocess\.env\.PWD\b/g,
]

/** The start of a path literal that is neither absolute nor built from a variable. */
const RELATIVE = '[\'"`](?![/\\\\\'"`]|\\$\\{|[A-Za-z]:|file:)'
/** The `fs` calls that take a path, with and without `Sync`. This test calls none of them: it reads source through source-tree.ts. */
const FS_CALLS = '(?:read(?:File|dir)|opendir|open|l?stat|access|realpath|copyFile|cp)(?:Sync)?|existsSync|createReadStream'

/** Calls that take a relative path from the working directory without naming it. */
const IMPLICIT = [
  new RegExp(`\\bpath\\.resolve\\(\\s*${RELATIVE}`, 'g'),
  new RegExp(`(?<![\\w$])(?:(?:fs|fsp|fsPromises|promises)\\.)*(?<!\\.)(?:${FS_CALLS})\\(\\s*${RELATIVE}`, 'g'),
  new RegExp(`\\b(?:fs|fsp|fsPromises|promises)\\.(?:${FS_CALLS})\\(\\s*${RELATIVE}`, 'g'),
]
const BARE_RESOLVE = new RegExp(`(?<![.\\w])resolve\\(\\s*${RELATIVE}`, 'g')
const IMPORTS_RESOLVE = /\bimport\s*\{[^}]*\bresolve\b[^}]*\}\s*from\s*['"](?:node:)?path['"]/

const count = (text: string, patterns: RegExp[]): number =>
  patterns.reduce((sum, pattern) => sum + [...text.matchAll(pattern)].length, 0)

const explicitUses = (code: string): number => count(code, WORKING_DIRECTORY)
const readsRelativePath = (code: string): boolean =>
  count(code, IMPORTS_RESOLVE.test(code) ? [...IMPLICIT, BARE_RESOLVE] : IMPLICIT) > 0

function shippedPaths(): string[] {
  const treeModule = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'standalone-tree.mjs')).href
  const program = `
    import { APP_FILES } from ${JSON.stringify(treeModule)}
    process.stdout.write(JSON.stringify(APP_FILES.map((entry) => entry.path)))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { cwd: REPO_ROOT, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as string[]
}

const within = (read: string, shipped: string): boolean => read === shipped || read.startsWith(`${shipped}/`)

describe('the files the server reads from its working directory', () => {
  const sources = readSourceFiles({ roots: ROOTS, extensions: ['.ts', '.tsx', '.mts', '.js', '.mjs'], exclude: DEVELOPMENT_ONLY }).map(
    ({ rel, text }) => ({ rel, code: stripComments(text) }),
  )

  it('every use of the working directory is on the list, and the list is current', () => {
    const found = Object.fromEntries(sources.map(({ rel, code }) => [rel, explicitUses(code)] as const).filter(([, uses]) => uses > 0))
    // A new or extra use: say in READERS what it reads, and add that to APP_FILES
    // (scripts/lib/standalone-tree.mjs) if the tree does not hold it. A use that
    // is gone: lower or delete the entry.
    expect(found).toEqual(Object.fromEntries(Object.entries(READERS).map(([rel, { uses }]) => [rel, uses])))
  })

  it('no code reads a relative path without naming the working directory', () => {
    expect(sources.filter(({ code }) => readsRelativePath(code)).map(({ rel }) => rel)).toEqual([])
  })

  it('what each reads is in the shipped tree', () => {
    const shipped = [...shippedPaths(), ...FROM_THE_BUILDS]
    const missing = Object.entries(READERS).flatMap(([rel, { reads = [] }]) =>
      reads.filter((read) => !shipped.some((entry) => within(read, entry))).map((read) => `${rel}: ${read}`),
    )
    expect(missing).toEqual([])
    expect(Object.entries(READERS).filter(([, { reads, notShipped }]) => !reads && !notShipped)).toEqual([])
  })

  it.each([
    "path.resolve(process.cwd(), 'data')",
    'join(process.cwd(), "data")',
    '`${process.cwd()}/data`',
    "const root = process.cwd(); const dir = join(root, 'data')",
    "process['cwd']()",
    'const { cwd } = process',
    "import { cwd } from 'node:process'",
    "join(process.env.PWD ?? '', 'data')",
  ])('sees %s', (code) => {
    expect(explicitUses(code)).toBe(1)
  })

  it.each([
    "path.resolve('data')",
    "import { resolve } from 'node:path'\nresolve('data', 'x')",
    'fs.readFileSync("data/x.json")',
    'await readFile(`data/${name}`)',
    "existsSync('./data')",
  ])('sees the relative path in %s', (code) => {
    expect(readsRelativePath(code)).toBe(true)
  })

  it.each([
    "Promise.resolve('data')",
    "new Promise((resolve) => resolve('data'))",
    "readFileSync('/etc/hosts')",
    'readFile(`${dir}/x`)',
    "require.resolve('x')",
    "dialog.open('settings')",
  ])('lets %s be', (code) => {
    expect(explicitUses(code)).toBe(0)
    expect(readsRelativePath(code)).toBe(false)
  })
})
