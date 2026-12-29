/**
 * The server and the background-job child are ES modules built by Vite
 * (`vite build --app`, `vite.config.mts`) into `dist/server/`. A bundled
 * package keeps its `import.meta.url`, `import.meta.dirname` and `__dirname`
 * (Rolldown defines it from `import.meta.dirname`), but they now name the
 * bundle's folder, not the package's own. A package that finds its own files
 * that way (fontkit 3 did, through unicode-properties' `new URL('./data.trie',
 * import.meta.url)`) therefore fails in every packaged build (the tarball, the
 * Electron shell and Docker) the moment it runs, while `npm run dev`, which
 * loads every package from `node_modules`, keeps working. With the child
 * broken every job fails: summaries, embeddings, memory extraction. The fix
 * for a package found here is an entry in `server/externals.json`, never a
 * downgrade.
 *
 * This test runs the real build into a temporary folder and finds every use of
 * those names in what was bundled (named by the module the bundle's region
 * comments attribute it to, where there is one). Only the uses listed below,
 * each with its reason, may remain.
 */

import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'

import { stripComments } from '../../helpers/source-tree'

const REPO_ROOT = path.join(__dirname, '..', '..', '..')

/**
 * Uses that may remain, by the line they are on, each with whose it is and why
 * it is harmless. (Rolldown does not mark every module it inlines with a region
 * comment, so a use is matched by its line.)
 */
const ALLOWED: { line: RegExp; why: string }[] = [
  {
    line: /^if \(typeof __nccwpck_require__ !== "undefined"\) __nccwpck_require__\.ab = __dirname \+ "\/";$/,
    why: "@next/env (server/load-env.ts): ncc's asset base for files it does not have; nothing reads through it",
  },
]

const LOCATION = /\bimport\.meta\.(?:url|dirname|filename)\b|\b__dirname\b|\b__filename\b/
/** Rolldown's own lines: the `require` it defines for CommonJS code, and `__dirname` from `import.meta.dirname`. */
const ROLLDOWN_SHIM = /createRequire(?:\s+as\s+\w+)?\s*\(import\.meta\.url\)|var __dirname = import\.meta\.dirname;|var __filename = import\.meta\.filename;/

/** Builds with the repository's own config into `outDir`, the one thing it changes. */
const buildScript = (outDir: string): string => `
import { createBuilder } from ${JSON.stringify(pathToFileURL(require.resolve('vite')).href)};
const root = ${JSON.stringify(REPO_ROOT)};
const outDir = ${JSON.stringify(outDir)};
const builder = await createBuilder({
  configFile: root + '/vite.config.mts',
  logLevel: 'error',
  environments: {
    server: { build: { outDir, sourcemap: false } },
    jobChild: { build: { outDir, sourcemap: false } },
  },
});
await builder.buildApp();
`

interface Use {
  file: string
  module: string
  text: string
}

/**
 * Every use of a location name in one bundled file, attributed to the source
 * module the bundle says it came from. The module's name is in a comment, so it
 * is read from the line as written, and the use from the line without comments.
 */
function locationUsesIn(text: string): Omit<Use, 'file'>[] {
  const uses: Omit<Use, 'file'>[] = []
  const code = stripComments(text).split('\n')
  let source = '(bundle)'
  text.split('\n').forEach((line, i) => {
    const region = /^\/\/(?:#region)?\s+((?:node_modules|lib|server|migrations|packages|plugins)\/\S+)/.exec(line.trim())
    if (region) source = region[1]
    const trimmed = code[i].trim()
    if (!ROLLDOWN_SHIM.test(trimmed) && LOCATION.test(trimmed)) uses.push({ module: source, text: trimmed.slice(0, 160) })
  })
  return uses
}

/** The uses in every bundled file under `dir`. */
function locationUses(dir: string): Use[] {
  const uses: Use[] = []
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.mjs')) {
        uses.push(...locationUsesIn(fs.readFileSync(full, 'utf8')).map((use) => ({ file: path.relative(dir, full), ...use })))
      }
    }
  }
  walk(dir)
  return uses
}

describe('the scan of a bundled file', () => {
  it.each([
    ['after the end of a block comment', '/**\n * A lamp.\n */ const a = import.meta.url', 'const a = import.meta.url'],
    ['on a line that begins with a multiplication', 'const a = 2\n  * sizeOf(__dirname)', '* sizeOf(__dirname)'],
    ['after a comment on its own line', '/* a lamp */ const a = __filename', 'const a = __filename'],
  ])('finds a use %s', (_where, text, at) => {
    const uses = locationUsesIn(`//#region node_modules/lamp/index.js\n${text}\n//#endregion`)
    expect(uses).toEqual([{ module: 'node_modules/lamp/index.js', text: at }])
  })

  it('finds nothing in a comment or in the lines Rolldown writes', () => {
    const text = '// import.meta.url\n/* __dirname */\n/**\n * __filename\n */\nconst a = 1 // __dirname\nvar __dirname = import.meta.dirname;'
    expect(locationUsesIn(text)).toEqual([])
  })
})

describe('server and job-child bundles — a bundled package never locates itself', () => {
  let outDir: string

  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-server-bundle-'))
    const script = path.join(outDir, 'build.mjs')
    fs.writeFileSync(script, buildScript(path.join(outDir, 'out')))
    execFileSync(process.execPath, [script], {
      cwd: REPO_ROOT,
      stdio: 'pipe',
      encoding: 'utf8',
    })
  }, 120000)

  afterAll(() => {
    fs.rmSync(outDir, { recursive: true, force: true })
  })

  it('builds both entries', () => {
    expect(fs.existsSync(path.join(outDir, 'out', 'main.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(outDir, 'out', 'child-entry.mjs'))).toBe(true)
  })

  it('keeps fontkit external, since unicode-properties reads data.trie through import.meta.url', () => {
    const externals = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'server', 'externals.json'), 'utf8')) as {
      external: { name: string }[]
    }
    expect(externals.external.map((e) => e.name)).toContain('fontkit')
  })

  it('has no bundled module that names its own location, beyond the listed ones', () => {
    const uses = locationUses(path.join(outDir, 'out'))
    const unexpected = uses.filter((u) => !ALLOWED.some((a) => a.line.test(u.text)))
    expect(unexpected).toEqual([])
    // Every allowance still applies.
    expect(ALLOWED.filter((a) => !uses.some((u) => a.line.test(u.text))).map((a) => a.why)).toEqual([])
  })
})
